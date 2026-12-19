#!/usr/bin/env node
// weights-ledger — read-only disk ledger for local AI models.
// Never deletes or modifies anything, no network.

import os from "node:os";
import path from "node:path";
import { readFileSync } from "node:fs";
import { scan, hasFindings } from "../src/scan.js";
import { renderText, renderJson, renderCsv, renderHtml } from "../src/report.js";
import { messages, pickLang, format } from "../src/i18n.js";
import { defaultRoots } from "../src/paths.js";

const VERSION = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
).version;

function parseArgs(argv) {
  const opts = {
    json: false,
    csv: false,
    html: false,
    lang: null,
    strict: false,
    color: true,
    top: 15,
    staleDays: 90,
    minDuplicateMb: 1,
    fullHash: false,
    only: null,
    overrides: {},
    extraPaths: [],
  };
  const needValue = (flag, i) => {
    if (i + 1 >= argv.length) {
      console.error(`Missing value for ${flag}`);
      process.exit(2);
    }
    return argv[i + 1];
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    switch (arg) {
      case "--json": opts.json = true; break;
      case "--csv": opts.csv = true; break;
      case "--html": opts.html = true; break;
      case "--lang": opts.lang = needValue(arg, i); i++; break;
      case "--ollama-dir": opts.overrides.ollama = needValue(arg, i); i++; break;
      case "--hf-dir": opts.overrides.huggingface = needValue(arg, i); i++; break;
      case "--lmstudio-dir": opts.overrides.lmstudio = needValue(arg, i); i++; break;
      case "--comfyui-dir": opts.overrides.comfyui = needValue(arg, i); i++; break;
      case "--path": opts.extraPaths.push(needValue(arg, i)); i++; break;
      case "--only":
        opts.only = needValue(arg, i).split(",").map((s) => s.trim()).filter(Boolean);
        i++;
        break;
      case "--stale-days": opts.staleDays = Number(needValue(arg, i)); i++; break;
      case "--min-duplicate-mb": opts.minDuplicateMb = Number(needValue(arg, i)); i++; break;
      case "--top": opts.top = Number(needValue(arg, i)); i++; break;
      case "--full-hash": opts.fullHash = true; break;
      case "--strict": opts.strict = true; break;
      case "--no-color": opts.color = false; break;
      case "-h": case "--help": opts.help = true; break;
      case "-v": case "--version": opts.version = true; break;
      default:
        if (arg.startsWith("-")) {
          const t = messages[pickLang(opts.lang)];
          console.error(format(t.unknownOption, { arg }));
          process.exit(2);
        }
        opts.extraPaths.push(arg);
    }
  }
  if (opts.lang && opts.lang !== "en" && opts.lang !== "zh") {
    const t = messages.en;
    console.error(format(t.badLang, { lang: opts.lang }));
    process.exit(2);
  }
  for (const [flag, value] of [
    ["--stale-days", opts.staleDays],
    ["--min-duplicate-mb", opts.minDuplicateMb],
    ["--top", opts.top],
  ]) {
    if (!Number.isFinite(value) || value < 0) {
      console.error(`${flag} must be a non-negative number`);
      process.exit(2);
    }
  }
  return opts;
}

function buildRoots(opts) {
  // An explicit --<tool>-dir replaces every default root for that tool
  // (including the legacy LM Studio location) with the one given.
  let roots = [];
  const overridden = new Set();
  for (const root of defaultRoots({
    platform: process.platform,
    env: process.env,
    homedir: os.homedir(),
  })) {
    if (opts.overrides[root.tool]) {
      if (overridden.has(root.tool)) continue;
      overridden.add(root.tool);
      roots.push({ tool: root.tool, dir: path.resolve(opts.overrides[root.tool]) });
    } else {
      roots.push({ tool: root.tool, dir: path.resolve(root.dir) });
    }
  }
  for (const extra of opts.extraPaths) {
    const eq = extra.indexOf("=");
    if (eq > 0 && !extra.slice(0, eq).includes(path.sep)) {
      roots.push({
        tool: extra.slice(0, eq),
        dir: path.resolve(extra.slice(eq + 1)),
      });
    } else {
      roots.push({ tool: "custom", dir: path.resolve(extra) });
    }
  }
  if (opts.only) {
    roots = roots.filter((root) => opts.only.includes(root.tool));
  }
  return roots;
}

const opts = parseArgs(process.argv.slice(2));
const lang = pickLang(opts.lang);
const t = messages[lang];

if (opts.help) {
  console.log(t.usage);
  process.exit(0);
}
if (opts.version) {
  console.log(VERSION);
  process.exit(0);
}

const result = await scan({
  roots: buildRoots(opts),
  staleDays: opts.staleDays,
  minDuplicateBytes: opts.minDuplicateMb * 1024 * 1024,
  fullHash: opts.fullHash,
});

if (!result.tools.some((tool) => tool.exists)) {
  console.error(t.noDirs);
  process.exit(2);
}

const formats = [opts.json, opts.csv, opts.html].filter(Boolean).length;
if (formats > 1) {
  console.error("Choose only one of --json, --csv, --html");
  process.exit(2);
}
if (opts.json) {
  console.log(renderJson(result));
} else if (opts.csv) {
  process.stdout.write(renderCsv(result));
} else if (opts.html) {
  process.stdout.write(renderHtml(result, lang));
} else {
  const color = opts.color && process.stdout.isTTY && !process.env.NO_COLOR;
  console.log(renderText(result, lang, { color, top: opts.top }));
}

process.exit(opts.strict && hasFindings(result) ? 1 : 0);
