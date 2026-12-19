#!/usr/bin/env node
// Generates a tiny fake model directory tree for demos and tests.
// No real model weights, just a few KB of deterministic bytes arranged
// like Ollama / LM Studio / Hugging Face would lay them out:
//
//   <dir>/ollama/models/manifests/registry.ollama.ai/library/{llama-demo,qwen-demo}/latest
//   <dir>/ollama/models/blobs/sha256-<hex>           (shared + exclusive layers)
//   <dir>/ollama/models/blobs/sha256-<hex>           (orphan, unreferenced)
//   <dir>/ollama/models/blobs/sha256-<hex>-partial   (interrupted pull)
//   <dir>/lmstudio/models/demo/model.gguf            (byte-identical copy of a blob)
//   <dir>/huggingface/hub/models--demo/snapshots/.../model.safetensors
//   <dir>/huggingface/hub/.../blobs/<hex>.incomplete (interrupted HF download)
//
// Usage: node examples/make-fixture.js [target-dir]   (default: examples/demo)

import { createHash } from "node:crypto";
import { mkdir, symlink, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

function fakeBytes(seed, size) {
  const chunks = [];
  let produced = 0;
  let counter = 0;
  while (produced < size) {
    const block = createHash("sha256").update(`${seed}:${counter++}`).digest();
    chunks.push(block);
    produced += block.length;
  }
  return Buffer.concat(chunks).subarray(0, size);
}

function digestOf(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

export async function makeFixture(baseDir) {
  const ollamaModels = path.join(baseDir, "ollama", "models");
  const blobsDir = path.join(ollamaModels, "blobs");
  const manifestsDir = path.join(
    ollamaModels, "manifests", "registry.ollama.ai", "library",
  );
  await mkdir(blobsDir, { recursive: true });

  // Layers: one shared by both models, one exclusive to each.
  const sharedLayer = fakeBytes("shared-layer", 4096);
  const llamaLayer = fakeBytes("llama-layer", 8192);
  const qwenLayer = fakeBytes("qwen-layer", 6144);
  const config = fakeBytes("config", 128);
  const orphan = fakeBytes("orphan", 2048);
  const partial = fakeBytes("partial", 1024);

  const writeBlob = async (buffer, suffix = "") => {
    const name = `sha256-${digestOf(buffer)}${suffix}`;
    await writeFile(path.join(blobsDir, name), buffer);
    return { digest: `sha256:${digestOf(buffer)}`, size: buffer.length, name };
  };

  const shared = await writeBlob(sharedLayer);
  const llama = await writeBlob(llamaLayer);
  const qwen = await writeBlob(qwenLayer);
  const cfg = await writeBlob(config);
  await writeBlob(orphan);
  await writeBlob(partial, "-partial");

  const writeManifest = async (model, layers, mtimeDaysAgo) => {
    const dir = path.join(manifestsDir, model);
    await mkdir(dir, { recursive: true });
    const manifest = {
      schemaVersion: 2,
      mediaType: "application/vnd.docker.distribution.manifest.v2+json",
      config: {
        mediaType: "application/vnd.docker.container.image.v1+json",
        digest: cfg.digest,
        size: cfg.size,
      },
      layers: layers.map((layer) => ({
        mediaType: "application/vnd.ollama.image.model",
        digest: layer.digest,
        size: layer.size,
      })),
    };
    const file = path.join(dir, "latest");
    await writeFile(file, JSON.stringify(manifest, null, 2));
    if (mtimeDaysAgo) {
      const when = new Date(Date.now() - mtimeDaysAgo * 86400000);
      await utimes(file, when, when);
    }
  };

  await writeManifest("llama-demo", [shared, llama], 0);
  // qwen-demo is long-unused: stale by manifest mtime.
  await writeManifest("qwen-demo", [shared, qwen], 200);

  // LM Studio copy of the exact same bytes as llama's exclusive layer:
  // the classic "downloaded the same GGUF twice" duplicate.
  const lmDir = path.join(baseDir, "lmstudio", "models", "demo");
  await mkdir(lmDir, { recursive: true });
  await writeFile(path.join(lmDir, "llama-demo-q4.gguf"), llamaLayer);

  // Hugging Face cache with one model file and one interrupted download.
  const hfSnapshot = path.join(
    baseDir, "huggingface", "hub", "models--demo--tiny", "snapshots", "abc123",
  );
  const hfBlobs = path.join(
    baseDir, "huggingface", "hub", "models--demo--tiny", "blobs",
  );
  await mkdir(hfSnapshot, { recursive: true });
  await mkdir(hfBlobs, { recursive: true });
  await writeFile(
    path.join(hfSnapshot, "model.safetensors"),
    fakeBytes("hf-model", 5120),
  );
  await writeFile(
    path.join(hfBlobs, `${digestOf(fakeBytes("hf-partial", 10))}.incomplete`),
    fakeBytes("hf-partial", 1536),
  );
  // A blob referenced by two snapshot revisions (shared within the repo),
  // plus an orphan blob no snapshot references.
  const hfBlob = fakeBytes("hf-blob", 4096);
  const hfBlobName = digestOf(hfBlob);
  await writeFile(path.join(hfBlobs, hfBlobName), hfBlob);
  await writeFile(
    path.join(hfBlobs, digestOf(fakeBytes("hf-orphan", 10))),
    fakeBytes("hf-orphan", 2048),
  );
  const hfSnapshot2 = path.join(
    baseDir, "huggingface", "hub", "models--demo--tiny", "snapshots", "def456",
  );
  await mkdir(hfSnapshot2, { recursive: true });
  for (const snap of [hfSnapshot, hfSnapshot2]) {
    try {
      await symlink(
        path.join("..", "..", "blobs", hfBlobName),
        path.join(snap, "model-q8_0.gguf"),
      );
    } catch {
      // No symlink permission (e.g. Windows without Developer Mode):
      // fall back to a plain copy, like HF itself does there.
      await writeFile(path.join(snap, "model-q8_0.gguf"), hfBlob);
    }
  }
  const hfRefs = path.join(
    baseDir, "huggingface", "hub", "models--demo--tiny", "refs",
  );
  await mkdir(hfRefs, { recursive: true });
  await writeFile(path.join(hfRefs, "main"), "abc123");

  return {
    baseDir,
    ollamaDir: ollamaModels,
    lmstudioDir: path.join(baseDir, "lmstudio", "models"),
    hfDir: path.join(baseDir, "huggingface", "hub"),
    sizes: {
      shared: sharedLayer.length,
      llama: llamaLayer.length,
      qwen: qwenLayer.length,
      config: config.length,
      orphan: orphan.length,
      partial: partial.length,
      hfPartial: 1536,
      hfModel: 5120,
      hfBlob: 4096,
      hfOrphan: 2048,
    },
  };
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const target = path.resolve(process.argv[2] || "examples/demo");
  const fixture = await makeFixture(target);
  console.log(`Fixture written to ${target}`);
  console.log(
    `Try: node bin/weights-ledger.js --ollama-dir ${fixture.ollamaDir} ` +
      `--lmstudio-dir ${fixture.lmstudioDir} --hf-dir ${fixture.hfDir} ` +
      `--only ollama,lmstudio,huggingface --min-duplicate-mb 0`,
  );
}
