// weights-ledger core scanner.
// Pure local, read-only: it stats and (for duplicate detection) reads model
// files. It never deletes, moves, or modifies anything, and never networks.

import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, open, readdir, readFile } from "node:fs/promises";
import path from "node:path";

export const MODEL_EXTENSIONS = new Set([
  ".gguf", ".safetensors", ".bin", ".pt", ".pth", ".ckpt", ".onnx", ".ggml",
]);

const PARTIAL_PATTERNS = [
  /\.partial($|[-.])/i,
  /-partial($|[-.])/i,
  /\.incomplete$/i,
  /\.part$/i,
  /\.download$/i,
  /\.crdownload$/i,
  /\.aria2$/i,
  /\.tmp$/i,
];

export function isPartialName(name) {
  return PARTIAL_PATTERNS.some((re) => re.test(name));
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return "?";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  const digits = unit === 0 ? 0 : value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(digits)} ${units[unit]}`;
}

async function safeLstat(p) {
  try {
    return await lstat(p);
  } catch {
    return null;
  }
}

// Walk a directory without following symlinks (Hugging Face snapshots are
// symlinks into blobs/; following them would double-count). Returns files
// with size/mtime/inode, plus a symlink count.
export async function walkFiles(root) {
  const files = [];
  let symlinks = 0;
  const stack = [root];
  while (stack.length > 0) {
    const dir = stack.pop();
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        symlinks++;
        continue;
      }
      if (entry.isDirectory()) {
        stack.push(full);
        continue;
      }
      if (!entry.isFile()) continue;
      const st = await safeLstat(full);
      if (!st) continue;
      files.push({
        path: full,
        name: entry.name,
        size: st.size,
        mtimeMs: st.mtimeMs,
        dev: st.dev,
        ino: st.ino,
      });
    }
  }
  return { files, symlinks };
}

function digestToBlobName(digest) {
  // "sha256:abc..." -> "sha256-abc..."
  return digest.replace(":", "-");
}

// Parse an Ollama models directory:
//   <root>/manifests/<registry>/<namespace>/<model>/<tag>  (JSON)
//   <root>/blobs/sha256-<hex>                              (layer files)
//   <root>/blobs/sha256-<hex>-partial*                     (interrupted pulls)
export async function scanOllama(root, { staleDays, now }) {
  const manifestsDir = path.join(root, "manifests");
  const blobsDir = path.join(root, "blobs");
  const { files: manifestFiles } = await walkFiles(manifestsDir);
  const { files: blobFiles } = await walkFiles(blobsDir);

  const blobByName = new Map(blobFiles.map((f) => [f.name, f]));
  const models = [];
  const digestRefs = new Map(); // digest -> Set of model names
  const digestSize = new Map(); // digest -> bytes (actual file, else manifest)
  const parseErrors = [];

  for (const mf of manifestFiles) {
    let manifest;
    try {
      manifest = JSON.parse(await readFile(mf.path, "utf8"));
    } catch (err) {
      parseErrors.push({ path: mf.path, error: String(err.message || err) });
      continue;
    }
    const rel = path.relative(manifestsDir, mf.path).split(path.sep);
    // registry/namespace/model/tag ; library namespace is implicit in CLI names
    const tag = rel[rel.length - 1];
    const modelPart = rel[rel.length - 2] || "unknown";
    const namespace = rel[rel.length - 3];
    const name =
      namespace && namespace !== "library"
        ? `${namespace}/${modelPart}:${tag}`
        : `${modelPart}:${tag}`;

    const digests = [];
    const addDigest = (digest, size) => {
      if (!digest) return;
      digests.push(digest);
      if (!digestRefs.has(digest)) digestRefs.set(digest, new Set());
      digestRefs.get(digest).add(name);
      const blob = blobByName.get(digestToBlobName(digest));
      const actual = blob ? blob.size : size || 0;
      digestSize.set(digest, Math.max(digestSize.get(digest) || 0, actual));
    };
    if (manifest.config) addDigest(manifest.config.digest, manifest.config.size);
    for (const layer of manifest.layers || []) addDigest(layer.digest, layer.size);

    const uniqueDigests = [...new Set(digests)];
    const missing = uniqueDigests.filter(
      (d) => !blobByName.has(digestToBlobName(d)),
    );
    models.push({
      name,
      manifestPath: mf.path,
      mtimeMs: mf.mtimeMs,
      digests: uniqueDigests,
      missingDigests: missing,
    });
  }

  // Second pass: now that every digest's refcount is known, split each
  // model's bytes into exclusive (freed by `ollama rm`) vs shared (kept).
  for (const model of models) {
    let total = 0;
    let exclusive = 0;
    let shared = 0;
    for (const digest of model.digests) {
      const size = digestSize.get(digest) || 0;
      total += size;
      if (digestRefs.get(digest).size === 1) exclusive += size;
      else shared += size;
    }
    model.totalBytes = total;
    model.exclusiveBytes = exclusive;
    model.sharedBytes = shared;
    // What removing this model actually gives back. Shared layers stay
    // because another model still references them.
    model.reclaimableBytes = exclusive;
    model.stale = now - model.mtimeMs > staleDays * 86400000;
    model.suggestedCommand = `ollama rm ${model.name}`;
    delete model.digests;
  }
  models.sort((a, b) => b.totalBytes - a.totalBytes);

  const referencedNames = new Set(
    [...digestRefs.keys()].map(digestToBlobName),
  );
  const orphans = [];
  const partials = [];
  let totalBlobBytes = 0;
  for (const blob of blobFiles) {
    totalBlobBytes += blob.size;
    if (isPartialName(blob.name)) {
      partials.push(blob);
    } else if (!referencedNames.has(blob.name)) {
      orphans.push(blob);
    }
  }
  const sum = (arr) => arr.reduce((acc, f) => acc + f.size, 0);

  return {
    dir: root,
    models,
    orphans: orphans.sort((a, b) => b.size - a.size),
    partials: partials.sort((a, b) => b.size - a.size),
    orphanBytes: sum(orphans),
    partialBytes: sum(partials),
    totalBlobBytes,
    referencedBytes: totalBlobBytes - sum(orphans) - sum(partials),
    parseErrors,
    blobFiles,
  };
}

// Generic tool directory (HF cache, LM Studio, ComfyUI, custom paths).
export async function scanGenericDir(tool, root, { staleDays, now }) {
  const { files, symlinks } = await walkFiles(root);
  const seenInodes = new Set();
  let totalBytes = 0;
  let hardlinkDupes = 0;
  const modelFiles = [];
  const partials = [];
  for (const file of files) {
    const inodeKey = `${file.dev}:${file.ino}`;
    if (seenInodes.has(inodeKey)) {
      hardlinkDupes++;
      continue; // hardlink to a file already counted: no extra disk
    }
    seenInodes.add(inodeKey);
    totalBytes += file.size;
    const ext = path.extname(file.name).toLowerCase();
    const tagged = { ...file, tool };
    if (isPartialName(file.name)) partials.push(tagged);
    else if (MODEL_EXTENSIONS.has(ext)) modelFiles.push(tagged);
  }
  const stale = modelFiles.filter(
    (f) => now - f.mtimeMs > staleDays * 86400000,
  );
  return {
    tool,
    dir: root,
    totalBytes,
    fileCount: files.length,
    symlinksSkipped: symlinks,
    hardlinkDupesSkipped: hardlinkDupes,
    modelFiles: modelFiles.sort((a, b) => b.size - a.size),
    partials: partials.sort((a, b) => b.size - a.size),
    partialBytes: partials.reduce((acc, f) => acc + f.size, 0),
    stale: stale.sort((a, b) => b.size - a.size),
  };
}

const SAMPLE_BYTES = 64 * 1024;

// Hash strategy: files are grouped by exact size first (free), then only
// same-size candidates are hashed. By default we hash three 64 KiB samples
// (head/middle/tail) so a 40 GB model costs 192 KiB of reads; --full-hash
// streams the whole file for certainty.
export async function hashFile(filePath, size, { fullHash = false } = {}) {
  const hash = createHash("sha256");
  if (fullHash || size <= SAMPLE_BYTES * 3) {
    await new Promise((resolve, reject) => {
      const stream = createReadStream(filePath);
      stream.on("data", (chunk) => hash.update(chunk));
      stream.on("end", resolve);
      stream.on("error", reject);
    });
    return hash.digest("hex");
  }
  const handle = await open(filePath, "r");
  try {
    const offsets = [0, Math.floor(size / 2) - SAMPLE_BYTES / 2, size - SAMPLE_BYTES];
    for (const offset of offsets) {
      const buffer = Buffer.alloc(SAMPLE_BYTES);
      const { bytesRead } = await handle.read(buffer, 0, SAMPLE_BYTES, offset);
      hash.update(buffer.subarray(0, bytesRead));
    }
  } finally {
    await handle.close();
  }
  return `sample:${hash.digest("hex")}`;
}

// Cross-tool duplicate detection over model files (including Ollama blobs,
// which is how an Ollama pull and an LM Studio download of the same GGUF
// get matched). Same inode = hardlink, not a duplicate download.
export async function findDuplicates(files, { minBytes, fullHash = false }) {
  const bySize = new Map();
  for (const file of files) {
    if (file.size < minBytes) continue;
    if (!bySize.has(file.size)) bySize.set(file.size, []);
    bySize.get(file.size).push(file);
  }
  const groups = [];
  for (const [size, candidates] of bySize) {
    if (candidates.length < 2) continue;
    const byHash = new Map();
    for (const file of candidates) {
      let digest;
      try {
        digest = await hashFile(file.path, size, { fullHash });
      } catch {
        continue; // unreadable file: skip, never fail the whole report
      }
      if (!byHash.has(digest)) byHash.set(digest, []);
      byHash.get(digest).push(file);
    }
    for (const [digest, group] of byHash) {
      const uniqueInodes = new Map();
      for (const file of group) {
        uniqueInodes.set(`${file.dev}:${file.ino}`, file);
      }
      const unique = [...uniqueInodes.values()];
      if (unique.length < 2) continue;
      groups.push({
        size,
        hash: digest,
        sampled: digest.startsWith("sample:"),
        files: unique.map((f) => ({ tool: f.tool, path: f.path, size: f.size })),
        wasteBytes: size * (unique.length - 1),
      });
    }
  }
  return groups.sort((a, b) => b.wasteBytes - a.wasteBytes);
}

// roots: [{ tool: "ollama"|"huggingface"|"lmstudio"|"comfyui"|custom, dir }]
export async function scan({
  roots,
  staleDays = 90,
  minDuplicateBytes = 1024 * 1024,
  fullHash = false,
  now = Date.now(),
} = {}) {
  const tools = [];
  let ollama = null;
  const allModelFiles = [];
  const allPartials = [];
  const allStale = [];

  for (const { tool, dir } of roots) {
    const st = await safeLstat(dir);
    if (!st || !st.isDirectory()) {
      tools.push({ tool, dir, exists: false, totalBytes: 0 });
      continue;
    }
    if (tool === "ollama") {
      ollama = await scanOllama(dir, { staleDays, now });
      tools.push({
        tool,
        dir,
        exists: true,
        totalBytes: ollama.totalBlobBytes,
        modelCount: ollama.models.length,
      });
      for (const blob of ollama.blobFiles) {
        if (!isPartialName(blob.name)) {
          allModelFiles.push({ ...blob, tool: "ollama" });
        }
      }
      for (const p of ollama.partials) allPartials.push({ ...p, tool: "ollama" });
      delete ollama.blobFiles;
    } else {
      const result = await scanGenericDir(tool, dir, { staleDays, now });
      tools.push({
        tool,
        dir,
        exists: true,
        totalBytes: result.totalBytes,
        fileCount: result.fileCount,
        modelFileCount: result.modelFiles.length,
        symlinksSkipped: result.symlinksSkipped,
      });
      allModelFiles.push(...result.modelFiles);
      allPartials.push(...result.partials);
      for (const f of result.stale) allStale.push(f);
      // Keep the per-tool detail for the report, minus the bulky file list.
      const detail = tools[tools.length - 1];
      detail.largest = result.modelFiles.slice(0, 10);
      detail.staleCount = result.stale.length;
    }
  }

  const duplicates = await findDuplicates(allModelFiles, {
    minBytes: minDuplicateBytes,
    fullHash,
  });
  const duplicateWasteBytes = duplicates.reduce(
    (acc, g) => acc + g.wasteBytes,
    0,
  );
  const orphanBytes = ollama ? ollama.orphanBytes : 0;
  const partialBytes = allPartials.reduce((acc, f) => acc + f.size, 0);
  const staleOllamaModels = ollama ? ollama.models.filter((m) => m.stale) : [];

  return {
    generatedAt: new Date(now).toISOString(),
    staleDays,
    tools,
    ollama,
    duplicates,
    duplicateWasteBytes,
    partials: allPartials.sort((a, b) => b.size - a.size),
    staleFiles: allStale.sort((a, b) => b.size - a.size),
    totals: {
      totalBytes: tools.reduce((acc, t) => acc + t.totalBytes, 0),
      orphanBytes,
      partialBytes,
      duplicateWasteBytes,
      // Bytes that are provably not serving any installed model right now.
      // Stale-but-installed models are listed separately, not counted here.
      reclaimableBytes: orphanBytes + partialBytes + duplicateWasteBytes,
      staleOllamaReclaimableBytes: staleOllamaModels.reduce(
        (acc, m) => acc + m.reclaimableBytes,
        0,
      ),
    },
  };
}

export function hasFindings(result) {
  return result.totals.reclaimableBytes > 0;
}
