# 📒 weights-ledger

[![npm](https://img.shields.io/npm/v/weights-ledger)](https://www.npmjs.com/package/weights-ledger)
[![test](https://github.com/zhangyuanyang3217/weights-ledger/actions/workflows/test.yml/badge.svg)](https://github.com/zhangyuanyang3217/weights-ledger/actions/workflows/test.yml)
[![license](https://img.shields.io/npm/l/weights-ledger)](LICENSE)

**A read-only disk ledger for your local AI models.** It scans Ollama, Hugging Face, LM Studio and ComfyUI model folders and tells you — in plain language — what each model really costs on disk, and **exactly how much deleting it would give back**.

[中文说明](README.zh-CN.md)

The classic local-LLM disk mystery: `ollama list` says a model is 4.7 GB, you delete it, and only 900 MB comes back. That's shared layers — several models referencing the same blob. Generic disk cleaners can't tell you this, because they don't read Ollama manifests. weights-ledger does the accounting properly:

- **Exact reclaimable bytes per Ollama model.** Manifests are parsed, every blob's reference count is computed, and each model is split into exclusive bytes (freed by `ollama rm`) vs shared bytes (kept for other models). No double-counting.
- **Orphan blobs & interrupted downloads.** Leftover blobs no installed model references, plus `-partial` / `.incomplete` files from interrupted pulls, with sizes.
- **Exact Hugging Face repo accounting.** Each cached repo is priced as a whole (blobs are per-repo copies), orphan blobs no snapshot references are flagged, and every snapshot revision gets its own reclaimable number — blobs shared between revisions only free up with the last one. Stale repos come with a suggested `hf cache rm <repo>`, never executed for you.
- **Usage by quantization and family.** See how much of your disk is Q4_K_M vs Q8_0, Llama vs Qwen, grouped from model names.
- **Cross-tool duplicates.** The same GGUF downloaded once by Ollama and again by LM Studio is matched by size + sampled hash (head/middle/tail 64 KiB, so a 40 GB file costs 192 KiB of reads; `--full-hash` verifies byte-for-byte).
- **Long-unused models.** Flagged by mtime, with the exact `ollama rm …` command and what it would free — as a suggestion, never executed for you.
- **Read-only, always.** It never deletes, moves, or modifies anything. No network, no telemetry, zero runtime dependencies. It is a ledger, not a cleaner: you decide what goes, it just makes sure the numbers are honest.
- **Bilingual, exportable.** English and Chinese reports (`--lang zh`), auto-detected. `--json` for scripting, `--csv` for spreadsheets, `--html` for a self-contained report file, meaningful exit codes.

## Quick start

Requires Node.js 18+.

```bash
# scan the default locations
npx weights-ledger

# Chinese report
npx weights-ledger --lang zh

# custom locations / extra folders
npx weights-ledger --ollama-dir /mnt/nas/ollama/models --path ~/models

# JSON for scripts; exit 1 if reclaimable waste is found (CI-friendly)
npx weights-ledger --json --strict

# spreadsheet / shareable report exports
npx weights-ledger --csv > ledger.csv
npx weights-ledger --html > ledger.html
```

Exit codes: `0` ok · `1` waste found with `--strict` · `2` could not run.

## What it looks like

```
📒 weights-ledger — local AI model disk ledger (read-only)

Disk by tool
  Ollama: 42.3 GB · 9 model(s) · ~/.ollama/models
  LM Studio: 18.1 GB · 4 model file(s) · ~/.lmstudio/models

Ollama models — what deleting each one really gives back
  llama3.1:8b  total 4.70 GB · deleting frees 4.70 GB · shared layers kept 0 B
  llama3.1:8b-instruct-q8_0  total 8.50 GB · deleting frees 3.80 GB · shared layers kept 4.70 GB
  qwen2.5:14b  total 9.00 GB · deleting frees 9.00 GB · shared layers kept 0 B · untouched 90+ days
    If you no longer use it: ollama rm qwen2.5:14b  (frees 9.00 GB)

Orphan Ollama blobs (no installed model references them) — 2.30 GB
  ...

Same model downloaded more than once — 4.70 GB
  4.70 GB each × 2 copies — 4.70 GB wasted
    [Ollama] ~/.ollama/models/blobs/sha256-…
    [LM Studio] ~/.lmstudio/models/…/llama-3.1-8b.gguf

Summary
  Total model disk usage: 60.4 GB
  Provably reclaimable (orphans + partials + duplicate copies): 7.00 GB
```

## Supported tools and default paths

| Tool | Default path | Override |
| --- | --- | --- |
| Ollama | `$OLLAMA_MODELS`, `~/.ollama/models`, or `%USERPROFILE%\.ollama\models` on Windows | `--ollama-dir` |
| Hugging Face | `$HF_HUB_CACHE`, `$HF_HOME/hub`, `$XDG_CACHE_HOME/huggingface/hub`, or `~/.cache/huggingface/hub` (`%USERPROFILE%\.cache\huggingface\hub` on Windows) | `--hf-dir` |
| LM Studio | `~/.lmstudio/models` (`%USERPROFILE%\.lmstudio\models` on Windows), plus the legacy `~/.cache/lm-studio/models` when present | `--lmstudio-dir` |
| ComfyUI | `~/ComfyUI/models` | `--comfyui-dir` |
| Anything else | — | `--path [tool=]dir` (repeatable) or positional dirs |

Missing directories are reported and skipped, not an error. Symlinks are not followed (Hugging Face snapshots symlink into `blobs/`; following them would double-count), and hardlinks to already-counted files are counted once.

## How duplicate detection works

1. Group model files (`.gguf`, `.safetensors`, `.bin`, `.pt`, `.pth`, `.ckpt`, `.onnx`, plus Ollama blobs) by exact size — free.
2. Only same-size candidates are hashed: three 64 KiB samples (head/middle/tail) by default, so huge files stay cheap. `--full-hash` streams whole files for certainty before you delete a copy.
3. Files sharing an inode (hardlinks) are one copy, not a duplicate.

Files smaller than `--min-duplicate-mb` (default 1 MB) are ignored.

## Why not just use a disk cleaner?

Cleaners are great at "big files you might delete". They cannot answer "if I remove this Ollama model, how much actually comes back?" because that requires reading manifests and reference-counting shared layers — and hand-deleting blobs without that accounting is exactly how models get corrupted. weights-ledger only does the accounting and hands you safe, tool-native commands (`ollama rm …`) plus clearly-labelled leftovers. Deleting is always your call.

## Privacy

Pure local. No network calls, no telemetry, no writes. The only file contents ever read are Ollama manifest JSON and, for duplicate candidates, sampled (or with `--full-hash`, full) bytes of model files.

## Try the demo fixture

```bash
node examples/make-fixture.js examples/demo
node bin/weights-ledger.js \
  --ollama-dir examples/demo/ollama/models \
  --lmstudio-dir examples/demo/lmstudio/models \
  --hf-dir examples/demo/huggingface/hub \
  --only ollama,lmstudio,huggingface --min-duplicate-mb 0
```

The fixture is a few KB of deterministic fake bytes arranged like the real tools lay them out — shared layers, an orphan, partials, and a cross-tool duplicate included.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for the ground rules (read-only, no
network, zero dependencies) and [CHANGELOG.md](CHANGELOG.md) for release
history. Issues and PRs welcome — especially:

- **Real-world layouts**: a tool/path combination we misread (include the directory shape, not your weights).
- **False positives**: an "orphan" that is actually referenced, or a duplicate match that isn't.
- **Translations**: report text lives in `src/i18n.js`; adding a language is one new catalog.

Development:

```bash
npm test
node bin/weights-ledger.js --help
```

## License

MIT
