// weights-ledger core scanner.
// Pure local, read-only: it stats and (for duplicate detection) reads model
// files. It never deletes, moves, or modifies anything, and never networks.

import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, open, readdir, readFile, readlink } from "node:fs/promises";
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
  const symlinkEntries = [];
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
        let target = null;
        try {
          target = await readlink(full);
        } catch {
          // dangling or unreadable link: still recorded, target unknown
        }
        const st = await safeLstat(full);
        symlinkEntries.push({
          path: full,
          name: entry.name,
          target,
          mtimeMs: st ? st.mtimeMs : 0,
        });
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
  return { files, symlinks, symlinkEntries };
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

// Hugging Face hub cache accounting.
//
// Layout: <hub>/models--<org>--<name>/{blobs,snapshots/<rev>,refs}
// Snapshot entries are normally symlinks into ../../blobs/<hash>; on
// Windows without Developer Mode they may be plain copies instead. Both
// are handled: a blob is "referenced" when some snapshot links to it, and
// real files inside snapshots count toward the repo that holds them.
//
// Per repo we compute:
//   totalBytes       everything on disk under the repo folder
//   reclaimableBytes what removing the whole repo gives back (= totalBytes;
//                    blobs are per-repo copies, other repos keep theirs)
//   orphanBytes      blobs no snapshot references (safe leftovers)
//   partialBytes     .incomplete interrupted downloads
//   revisions[]      per-snapshot reclaimable: blobs only that revision
//                    references, so dropping one old revision can be priced
export async function scanHuggingFace(root, { staleDays, now }) {
  let repoDirs = [];
  try {
    repoDirs = (await readdir(root, { withFileTypes: true }))
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort();
  } catch {
    repoDirs = [];
  }

  const repos = [];
  const allFiles = [];
  const partials = [];
  let totalBytes = 0;

  for (const dirName of repoDirs) {
    const repoDir = path.join(root, dirName);
    const match = dirName.match(/^(models|datasets|spaces)--(.+)$/);
    const repoType = match ? match[1].slice(0, -1) : "other";
    const repoId = match
      ? match[2].replace(/--/g, "/")
      : dirName;

    const { files, symlinkEntries } = await walkFiles(repoDir);
    const blobsDir = path.join(repoDir, "blobs");
    const snapshotsDir = path.join(repoDir, "snapshots");

    const blobFiles = files.filter(
      (f) => path.dirname(f.path) === blobsDir,
    );
    const blobByName = new Map(blobFiles.map((f) => [f.name, f]));

    // Which blobs does each snapshot revision reference?
    const revisionRefs = new Map(); // rev -> Set of blob names
    const referencedBy = new Map(); // blob name -> Set of revs
    const noteRef = (rev, blobName) => {
      if (!revisionRefs.has(rev)) revisionRefs.set(rev, new Set());
      revisionRefs.get(rev).add(blobName);
      if (!referencedBy.has(blobName)) referencedBy.set(blobName, new Set());
      referencedBy.get(blobName).add(rev);
    };
    for (const link of symlinkEntries) {
      const rel = path.relative(snapshotsDir, link.path);
      if (rel.startsWith("..")) continue;
      const rev = rel.split(path.sep)[0];
      if (!link.target) continue;
      const resolved = path.resolve(path.dirname(link.path), link.target);
      if (path.dirname(resolved) === blobsDir) {
        noteRef(rev, path.basename(resolved));
      }
    }
    // Real files inside snapshots (Windows copies): they belong to that
    // revision directly and are priced with it.
    const revisionRealBytes = new Map();
    for (const file of files) {
      const rel = path.relative(snapshotsDir, file.path);
      if (rel.startsWith("..")) continue;
      const rev = rel.split(path.sep)[0];
      revisionRealBytes.set(rev, (revisionRealBytes.get(rev) || 0) + file.size);
      if (!revisionRefs.has(rev)) revisionRefs.set(rev, new Set());
    }

    const orphans = [];
    const repoPartials = [];
    for (const blob of blobFiles) {
      if (isPartialName(blob.name)) repoPartials.push({ ...blob, tool: "huggingface" });
      else if (!referencedBy.has(blob.name)) orphans.push(blob);
    }

    const revisions = [...revisionRefs.keys()].sort().map((rev) => {
      let exclusive = revisionRealBytes.get(rev) || 0;
      let shared = 0;
      for (const blobName of revisionRefs.get(rev)) {
        const blob = blobByName.get(blobName);
        if (!blob) continue;
        if (referencedBy.get(blobName).size === 1) exclusive += blob.size;
        else shared += blob.size;
      }
      return {
        revision: rev,
        reclaimableBytes: exclusive,
        sharedBytes: shared,
      };
    });

    // Hardlinks inside one repo (blob + snapshot copy) are one disk copy.
    const seenInodes = new Set();
    let repoTotal = 0;
    for (const file of files) {
      const key = `${file.dev}:${file.ino}`;
      if (seenInodes.has(key)) continue;
      seenInodes.add(key);
      repoTotal += file.size;
    }
    const newestMtime = files.reduce(
      (acc, f) => Math.max(acc, f.mtimeMs),
      0,
    );
    totalBytes += repoTotal;
    allFiles.push(...files.map((f) => ({ ...f, tool: "huggingface" })));
    partials.push(...repoPartials);

    repos.push({
      repoId,
      repoType,
      dir: repoDir,
      totalBytes: repoTotal,
      reclaimableBytes: repoTotal,
      orphanBytes: orphans.reduce((acc, f) => acc + f.size, 0),
      orphans: orphans.sort((a, b) => b.size - a.size),
      partialBytes: repoPartials.reduce((acc, f) => acc + f.size, 0),
      revisions,
      stale: newestMtime > 0 && now - newestMtime > staleDays * 86400000,
      mtimeMs: newestMtime,
      suggestedCommand:
        repoType === "model" ? `hf cache rm ${repoId}` : null,
    });
  }

  repos.sort((a, b) => b.totalBytes - a.totalBytes);
  return {
    dir: root,
    repos,
    totalBytes,
    orphanBytes: repos.reduce((acc, r) => acc + r.orphanBytes, 0),
    partialBytes: partials.reduce((acc, f) => acc + f.size, 0),
    partials,
    files: allFiles,
  };
}

// Quantization / model-family summary over named models and model files.
// Names are matched heuristically (GGUF-style quant tags, well-known family
// keywords); anything unrecognized lands in "unknown"/"other" rather than
// being guessed into a bucket.
const QUANT_PATTERNS = [
  [/\biq\d(?:_[a-z0-9]+)*\b/i, (m) => m.toUpperCase()],
  [/\bq\d(?:_[a-z0-9]+)*\b/i, (m) => m.toUpperCase()],
  [/\b(bf16|fp16|f16|fp32|f32|int8|int4|awq|gptq|mlx)\b/i, (m) =>
    m.toUpperCase()],
];
const FAMILY_PATTERNS = [
  [/llama/i, "Llama"],
  [/qwen/i, "Qwen"],
  [/mixtral|mistral/i, "Mistral"],
  [/gemma/i, "Gemma"],
  [/deepseek/i, "DeepSeek"],
  [/\bphi[-_\d]/i, "Phi"],
  [/command/i, "Command"],
  [/falcon/i, "Falcon"],
  [/\byi[-_\d]/i, "Yi"],
  [/stable[-_ ]?diffusion|sdxl/i, "Stable Diffusion"],
  [/flux/i, "FLUX"],
  [/whisper/i, "Whisper"],
  [/bert/i, "BERT"],
];

export function classifyModelName(name) {
  let quant = "unknown";
  for (const [re, fmt] of QUANT_PATTERNS) {
    const m = name.match(re);
    if (m) {
      quant = fmt(m[0]);
      break;
    }
  }
  let family = "other";
  for (const [re, label] of FAMILY_PATTERNS) {
    if (re.test(name)) {
      family = label;
      break;
    }
  }
  return { quant, family };
}

// entries: [{ name, bytes, tool }]
export function summarizeByQuantFamily(entries) {
  const byQuant = new Map();
  const byFamily = new Map();
  const add = (map, key, bytes) => {
    const row = map.get(key) || { name: key, bytes: 0, count: 0 };
    row.bytes += bytes;
    row.count++;
    map.set(key, row);
  };
  for (const entry of entries) {
    const { quant, family } = classifyModelName(entry.name);
    add(byQuant, quant, entry.bytes);
    add(byFamily, family, entry.bytes);
  }
  const rows = (map) =>
    [...map.values()].sort((a, b) => b.bytes - a.bytes);
  return { byQuant: rows(byQuant), byFamily: rows(byFamily) };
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
  let huggingface = null;
  const allModelFiles = [];
  const allPartials = [];
  const allStale = [];
  const summaryEntries = [];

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
      for (const model of ollama.models) {
        summaryEntries.push({
          name: model.name,
          bytes: model.totalBytes,
          tool: "ollama",
        });
      }
      delete ollama.blobFiles;
    } else if (tool === "huggingface") {
      huggingface = await scanHuggingFace(dir, { staleDays, now });
      tools.push({
        tool,
        dir,
        exists: true,
        totalBytes: huggingface.totalBytes,
        modelCount: huggingface.repos.length,
      });
      // Duplicate detection sees the actual weight files: blobs plus real
      // (non-symlink) snapshot files. Partials are excluded.
      for (const file of huggingface.files) {
        if (isPartialName(file.name)) continue;
        const inBlobs = file.path.includes(`${path.sep}blobs${path.sep}`);
        const ext = path.extname(file.name).toLowerCase();
        if (inBlobs || MODEL_EXTENSIONS.has(ext)) allModelFiles.push(file);
      }
      allPartials.push(...huggingface.partials);
      for (const repo of huggingface.repos) {
        summaryEntries.push({
          name: repo.repoId,
          bytes: repo.totalBytes,
          tool: "huggingface",
        });
        if (repo.stale) {
          allStale.push({
            tool: "huggingface",
            path: repo.dir,
            size: repo.totalBytes,
            mtimeMs: repo.mtimeMs,
          });
        }
      }
      delete huggingface.files;
      delete huggingface.partials;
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
      for (const file of result.modelFiles) {
        summaryEntries.push({ name: file.name, bytes: file.size, tool });
      }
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
  const hfOrphanBytes = huggingface ? huggingface.orphanBytes : 0;
  const partialBytes = allPartials.reduce((acc, f) => acc + f.size, 0);
  const staleOllamaModels = ollama ? ollama.models.filter((m) => m.stale) : [];

  return {
    generatedAt: new Date(now).toISOString(),
    staleDays,
    tools,
    ollama,
    huggingface,
    summary: summarizeByQuantFamily(summaryEntries),
    duplicates,
    duplicateWasteBytes,
    partials: allPartials.sort((a, b) => b.size - a.size),
    staleFiles: allStale.sort((a, b) => b.size - a.size),
    totals: {
      totalBytes: tools.reduce((acc, t) => acc + t.totalBytes, 0),
      orphanBytes,
      hfOrphanBytes,
      partialBytes,
      duplicateWasteBytes,
      // Bytes that are provably not serving any installed model right now.
      // Stale-but-installed models are listed separately, not counted here.
      reclaimableBytes:
        orphanBytes + hfOrphanBytes + partialBytes + duplicateWasteBytes,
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
