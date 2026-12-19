# Changelog

All notable changes to weights-ledger are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and versions follow [Semantic Versioning](https://semver.org/).

## [0.2.0] - Unreleased

### Added

- Hugging Face hub cache accounting: per-repo totals, exactly what removing
  a repo frees, orphan blobs no snapshot references, and per-revision
  reclaimable bytes (blobs shared between revisions of the same repo are
  only freed with the last referencing revision). Stale repos get a
  suggested `hf cache rm <repo>` command — suggested, never executed.
  HF orphan blobs now count toward the provably-reclaimable total.
- Windows default paths (`%USERPROFILE%\.ollama\models`,
  `%USERPROFILE%\.cache\huggingface\hub`, `%USERPROFILE%\.lmstudio\models`),
  the legacy LM Studio location (`~/.cache/lm-studio/models`) scanned
  alongside the current one, `HF_HUB_CACHE` support, and
  `$XDG_CACHE_HOME` support on Linux. Path logic is platform-parameterized
  and unit-tested for Windows layouts on any OS.
- `--csv` ledger export (tools, models, repos, revisions, waste items,
  raw byte counts) and `--html` self-contained report export.
- Usage summary by quantization level (Q4_K_M, Q8_0, IQ4_XS, BF16, …) and
  model family (Llama, Qwen, Mistral, …), grouped by name heuristics.
- Repository plumbing: CI workflow, issue templates, CONTRIBUTING guide,
  README badges, this changelog.

### Fixed

- The Hugging Face hub cache environment variable is `HF_HUB_CACHE`
  (the previously read `HUGGINGFACE_HUB_CACHE` is still accepted as an
  alias).

## [0.1.0] - 2026-12-19

### Added

- Initial release: read-only disk ledger for Ollama, Hugging Face,
  LM Studio and ComfyUI model folders.
- Exact per-model reclaimable bytes for Ollama via manifest parsing and
  shared-layer reference counting.
- Orphan blob and interrupted-download (partial) detection.
- Cross-tool duplicate detection by size + sampled hash
  (`--full-hash` for byte-for-byte verification).
- Long-unused model flagging with suggested `ollama rm` commands.
- Bilingual English/Chinese reports, `--json`, `--strict` exit codes.
