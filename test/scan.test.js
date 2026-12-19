import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { test, before, after } from "node:test";
import { fileURLToPath } from "node:url";

import { makeFixture } from "../examples/make-fixture.js";
import {
  scan, formatBytes, isPartialName, classifyModelName,
} from "../src/scan.js";
import { defaultRoots } from "../src/paths.js";
import { renderText, renderJson, renderCsv, renderHtml } from "../src/report.js";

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

test("reclaimable total = orphans + HF orphans + partials + duplicate waste", () => {
  const expected =
    fixture.sizes.orphan +
    fixture.sizes.hfOrphan +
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

test("HF repo accounting: total, orphan blobs, per-revision reclaimable", () => {
  const repo = result.huggingface.repos.find((r) => r.repoId === "demo/tiny");
  assert.ok(repo);
  const { hfModel, hfBlob, hfOrphan, hfPartial } = fixture.sizes;
  // On disk: snapshot copy + shared blob + orphan + partial + refs/main (6 B).
  assert.equal(repo.totalBytes, hfModel + hfBlob + hfOrphan + hfPartial + 6);
  assert.equal(repo.reclaimableBytes, repo.totalBytes);
  assert.equal(repo.orphanBytes, hfOrphan);
  assert.equal(repo.partialBytes, hfPartial);
  assert.equal(repo.suggestedCommand, "hf cache rm demo/tiny");
  assert.equal(result.totals.hfOrphanBytes, hfOrphan);
  // The blob is shared by both revisions: dropping one revision frees
  // only its own real files, not the shared blob.
  const abc = repo.revisions.find((r) => r.revision === "abc123");
  const def = repo.revisions.find((r) => r.revision === "def456");
  assert.equal(abc.sharedBytes, hfBlob);
  assert.equal(def.sharedBytes, hfBlob);
  assert.equal(abc.reclaimableBytes, hfModel);
  assert.equal(def.reclaimableBytes, 0);
});

test("Windows default paths use USERPROFILE and win32 separators", () => {
  const roots = defaultRoots({
    platform: "win32",
    env: { USERPROFILE: "C:\\Users\\demo" },
    homedir: "C:\\Users\\demo",
  });
  const byTool = (tool) => roots.filter((r) => r.tool === tool).map((r) => r.dir);
  assert.deepEqual(byTool("ollama"), ["C:\\Users\\demo\\.ollama\\models"]);
  assert.deepEqual(byTool("huggingface"), [
    "C:\\Users\\demo\\.cache\\huggingface\\hub",
  ]);
  assert.deepEqual(byTool("lmstudio"), [
    "C:\\Users\\demo\\.lmstudio\\models",
    "C:\\Users\\demo\\.cache\\lm-studio\\models",
  ]);
  // Env overrides win on Windows too.
  const overridden = defaultRoots({
    platform: "win32",
    env: {
      USERPROFILE: "C:\\Users\\demo",
      OLLAMA_MODELS: "D:\\ai\\ollama",
      HF_HUB_CACHE: "D:\\ai\\hf-hub",
    },
    homedir: "C:\\Users\\demo",
  });
  assert.equal(overridden.find((r) => r.tool === "ollama").dir, "D:\\ai\\ollama");
  assert.equal(
    overridden.find((r) => r.tool === "huggingface").dir,
    "D:\\ai\\hf-hub",
  );
});

test("POSIX defaults honor XDG_CACHE_HOME for the HF cache", () => {
  const roots = defaultRoots({
    platform: "linux",
    env: { XDG_CACHE_HOME: "/home/demo/.xdg-cache" },
    homedir: "/home/demo",
  });
  assert.equal(
    roots.find((r) => r.tool === "huggingface").dir,
    "/home/demo/.xdg-cache/huggingface/hub",
  );
  assert.equal(
    roots.find((r) => r.tool === "ollama").dir,
    "/home/demo/.ollama/models",
  );
});

test("quant and family classification from names", () => {
  assert.deepEqual(classifyModelName("llama-3.1-8b-instruct-q4_k_m.gguf"), {
    quant: "Q4_K_M",
    family: "Llama",
  });
  assert.deepEqual(classifyModelName("Qwen2.5-14B-IQ4_XS.gguf"), {
    quant: "IQ4_XS",
    family: "Qwen",
  });
  assert.deepEqual(classifyModelName("model.safetensors"), {
    quant: "unknown",
    family: "other",
  });
  const q4 = result.summary.byQuant.find((r) => r.name === "Q4");
  assert.equal(q4.bytes, fixture.sizes.llama);
  const llama = result.summary.byFamily.find((r) => r.name === "Llama");
  assert.ok(llama.bytes >= fixture.sizes.llama);
});

test("CSV and HTML exports carry the ledger numbers", () => {
  const csv = renderCsv(result);
  assert.match(csv, /^section,name,tool,total_bytes/m);
  assert.match(csv, /ollama_model,llama-demo:latest,ollama,/);
  assert.match(csv, /hf_repo,demo\/tiny,huggingface,/);
  assert.match(csv, /hf_orphan_blob,/);
  assert.match(csv, /by_quant,Q4,,8192/);
  const html = renderHtml(result, "zh");
  assert.match(html, /<!DOCTYPE html>/);
  assert.match(html, /demo\/tiny/);
  assert.match(html, /按量化等级汇总/);
  assert.doesNotMatch(html, /<script/);
});

test("CLI --csv/--html work and format flags conflict cleanly", async () => {
  const bin = path.join(projectRoot, "bin", "weights-ledger.js");
  const args = [
    "--ollama-dir", fixture.ollamaDir,
    "--hf-dir", fixture.hfDir,
    "--only", "ollama,huggingface",
    "--min-duplicate-mb", "0",
  ];
  const csv = await execFileAsync("node", [bin, ...args, "--csv"]);
  assert.match(csv.stdout, /hf_repo,demo\/tiny/);
  const html = await execFileAsync("node", [bin, ...args, "--html", "--lang", "en"]);
  assert.match(html.stdout, /Hugging Face repos/);
  await assert.rejects(
    execFileAsync("node", [bin, ...args, "--csv", "--json"]),
    (err) => err.code === 2,
  );
  const version = await execFileAsync("node", [bin, "--version"]);
  assert.match(version.stdout.trim(), /^\d+\.\d+\.\d+$/);
});
