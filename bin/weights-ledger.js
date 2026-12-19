#!/usr/bin/env node
// weights-ledger — read-only disk ledger for local AI models.
// Never deletes or modifies anything, no network.

import os from "node:os";
import path from "node:path";
import { scan, hasFindings } from "../src/scan.js";
import { renderText, renderJson } from "../src/report.js";
import { messages, pickLang, format } from "../src/i18n.js";

const VERSION = "0.1.0";
const home = os.homedir();

function defaultRoots() {
  const hfHome = process.env.HF_HOME || path.join(home, ".cache", "huggingface");
  return [
    {
      tool: "ollama",
      dir: process.env.OLLAMA_MODELS || path.join(home, ".ollama", "models"),
    },
    {
      tool: "huggingface",
      dir: process.env.HUGGINGFACE_HUB_CACHE || path.join(hfHome, "hub"),
    },
    { tool: "lmstudio", dir: path.join(home, ".lmstudio", "models") },
    { tool: "comfyui", dir: path.join(home, "ComfyUI", "models") },
  ];
}

function parseArgs(argv) {
  const opts = {
    json: false,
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
  let roots = defaultRoots().map((root) => ({
    tool: root.tool,
    dir: path.resolve(opts.overrides[root.tool] || root.dir),
  }));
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

if (opts.json) {
  console.log(renderJson(result));
} else {
  const color = opts.color && process.stdout.isTTY && !process.env.NO_COLOR;
  console.log(renderText(result, lang, { color, top: opts.top }));
}

process.exit(opts.strict && hasFindings(result) ? 1 : 0);
