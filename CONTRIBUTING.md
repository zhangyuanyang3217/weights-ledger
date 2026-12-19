# Contributing to weights-ledger

Thanks for helping make the ledger more honest. The project is small,
zero-dependency, and read-only by design — contributions that keep it that
way are very welcome.

## Ground rules

- **Read-only, always.** No feature may delete, move, or modify model
  files. Suggested commands (`ollama rm …`, `hf cache rm …`) are printed
  for the user to run themselves, never executed.
- **No network, no telemetry.** The scanner reads local manifests and,
  for duplicate candidates, sampled file bytes. Nothing leaves the machine.
- **Zero runtime dependencies.** Node.js 18+ standard library only.
- **Bilingual.** Every user-facing string lives in `src/i18n.js` with
  English and Chinese versions. Adding a language is one new catalog.
- **Honest numbers.** Shared layers/blobs are never double-counted, and
  heuristic results (mtime staleness, sampled hashes, name-based grouping)
  are labelled as hints, not proof.

## Development

```bash
npm test                 # node:test suite, includes fixture-based scans
npm run demo             # regenerate examples/demo fixture
node bin/weights-ledger.js --help
node bin/weights-ledger.js \
  --ollama-dir examples/demo/ollama/models \
  --lmstudio-dir examples/demo/lmstudio/models \
  --hf-dir examples/demo/huggingface/hub \
  --only ollama,lmstudio,huggingface --min-duplicate-mb 0
```

## What to include in issues and PRs

- **Real-world layouts**: a tool/path combination we misread. Include the
  directory shape (folder names, symlink vs copy), your OS, and the tool
  version — never your actual model weights.
- **False positives**: an "orphan" that is actually referenced, a
  duplicate match that isn't, a reclaimable number that looks wrong.
  The `--json` output for the relevant section helps a lot.
- **New tools**: a scanner for another model store should follow the
  Ollama/HF pattern — parse the store's own metadata, reference-count
  shared content, and price deletions exactly.

## Tests

New behavior needs a test. Fixture generation lives in
`examples/make-fixture.js`; extend it when a feature needs a new on-disk
shape, and assert exact byte counts rather than snapshots of formatted
output where possible.
