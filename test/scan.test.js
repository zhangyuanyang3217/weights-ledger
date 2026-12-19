import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { test, before, after } from "node:test";
import { fileURLToPath } from "node:url";

import { makeFixture } from "../examples/make-fixture.js";
import { scan, formatBytes, isPartialName } from "../src/scan.js";
import { renderText, renderJson } from "../src/report.js";

const execFileAsync = promisify(execFile);
const projectRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

let fixtureDir;
let fixture;
let result;

before(async () => {
  fixtureDir = await mkdtemp(path.join(os.tmpdir(), "weights-ledger-test-"));
  fixture = await makeFixture(fixtureDir);
  result = await scan({
    roots: [
      { tool: "ollama", dir: fixture.ollamaDir },
      { tool: "lmstudio", dir: fixture.lmstudioDir },
      { tool: "huggingface", dir: fixture.hfDir },
    ],
    staleDays: 90,
    minDuplicateBytes: 0,
  });
});

after(async () => {
  await rm(fixtureDir, { recursive: true, force: true });
});

test("shared layers are not double-counted in reclaimable bytes", () => {
  const llama = result.ollama.models.find((m) => m.name === "llama-demo:latest");
  const qwen = result.ollama.models.find((m) => m.name === "qwen-demo:latest");
  const { shared, llama: llamaSize, qwen: qwenSize, config } = fixture.sizes;

  // Total includes the shared layer and the shared config blob.
  assert.equal(llama.totalBytes, shared + llamaSize + config);
  assert.equal(qwen.totalBytes, shared + qwenSize + config);
  // Deleting one model only frees its exclusive layer: the shared layer
  // and config stay for the other model.
  assert.equal(llama.reclaimableBytes, llamaSize);
  assert.equal(qwen.reclaimableBytes, qwenSize);
  assert.equal(llama.sharedBytes, shared + config);
  assert.equal(llama.suggestedCommand, "ollama rm llama-demo:latest");
});

test("orphan and partial blobs are identified separately", () => {
  assert.equal(result.ollama.orphans.length, 1);
  assert.equal(result.ollama.orphanBytes, fixture.sizes.orphan);
  assert.equal(result.ollama.partials.length, 1);
  assert.equal(result.ollama.partialBytes, fixture.sizes.partial);
  // HF .incomplete counts as a partial too.
  assert.equal(
    result.totals.partialBytes,
    fixture.sizes.partial + fixture.sizes.hfPartial,
  );
});

test("cross-tool duplicate download is detected by size + sampled hash", () => {
  assert.equal(result.duplicates.length, 1);
  const group = result.duplicates[0];
  assert.equal(group.size, fixture.sizes.llama);
  assert.equal(group.wasteBytes, fixture.sizes.llama);
  const tools = group.files.map((f) => f.tool).sort();
  assert.deepEqual(tools, ["lmstudio", "ollama"]);
});

test("stale Ollama model is flagged with its reclaimable bytes", () => {
  const qwen = result.ollama.models.find((m) => m.name === "qwen-demo:latest");
  assert.equal(qwen.stale, true);
  assert.equal(
    result.totals.staleOllamaReclaimableBytes,
    fixture.sizes.qwen,
  );
  const llama = result.ollama.models.find((m) => m.name === "llama-demo:latest");
  assert.equal(llama.stale, false);
});

test("reclaimable total = orphans + partials + duplicate waste", () => {
  const expected =
    fixture.sizes.orphan +
    fixture.sizes.partial +
    fixture.sizes.hfPartial +
    fixture.sizes.llama;
  assert.equal(result.totals.reclaimableBytes, expected);
});

test("missing tool directories are reported, not fatal", async () => {
  const partial = await scan({
    roots: [
      { tool: "ollama", dir: path.join(fixtureDir, "does-not-exist") },
      { tool: "lmstudio", dir: fixture.lmstudioDir },
    ],
    minDuplicateBytes: 0,
  });
  assert.equal(partial.tools[0].exists, false);
  assert.equal(partial.tools[1].exists, true);
  assert.equal(partial.ollama, null);
});

test("bilingual reports render the key numbers", () => {
  const en = renderText(result, "en");
  assert.match(en, /llama-demo:latest/);
  assert.match(en, /deleting frees/);
  assert.match(en, /ollama rm qwen-demo:latest/);
  const zh = renderText(result, "zh");
  assert.match(zh, /删掉释放/);
  assert.match(zh, /孤儿/);
  const parsed = JSON.parse(renderJson(result));
  assert.equal(parsed.totals.reclaimableBytes, result.totals.reclaimableBytes);
});

test("formatBytes and partial-name detection", () => {
  assert.equal(formatBytes(0), "0 B");
  assert.equal(formatBytes(1536), "1.50 KB");
  assert.equal(formatBytes(5 * 1024 ** 3), "5.00 GB");
  assert.equal(isPartialName("sha256-abc-partial"), true);
  assert.equal(isPartialName("model.safetensors.incomplete"), true);
  assert.equal(isPartialName("model.gguf"), false);
});

test("CLI exits 0 normally, 1 with --strict when waste exists, 2 on bad usage", async () => {
  const bin = path.join(projectRoot, "bin", "weights-ledger.js");
  const args = [
    "--ollama-dir", fixture.ollamaDir,
    "--lmstudio-dir", fixture.lmstudioDir,
    "--hf-dir", fixture.hfDir,
    "--only", "ollama,lmstudio,huggingface",
    "--min-duplicate-mb", "0",
    "--lang", "zh",
    "--no-color",
  ];
  const ok = await execFileAsync("node", [bin, ...args]);
  assert.match(ok.stdout, /weights-ledger/);
  assert.match(ok.stdout, /删掉释放/);

  await assert.rejects(
    execFileAsync("node", [bin, ...args, "--strict"]),
    (err) => err.code === 1,
  );
  await assert.rejects(
    execFileAsync("node", [bin, "--lang", "fr"]),
    (err) => err.code === 2,
  );
  await assert.rejects(
    execFileAsync("node", [
      bin, "--only", "ollama", "--ollama-dir", path.join(fixtureDir, "nope"),
    ]),
    (err) => err.code === 2,
  );

  const json = await execFileAsync("node", [bin, ...args, "--json"]);
  const parsed = JSON.parse(json.stdout);
  assert.equal(parsed.ollama.models.length, 2);
});
