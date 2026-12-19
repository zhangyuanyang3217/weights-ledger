// Bilingual message catalog. Rule: every user-facing string lives here.

export function pickLang(flag) {
  if (flag === "zh" || flag === "en") return flag;
  const env = process.env.LANG || process.env.LC_ALL || "";
  return /zh/i.test(env) ? "zh" : "en";
}

export function format(template, vars) {
  return template.replace(/\{(\w+)\}/g, (_, key) =>
    vars[key] === undefined ? `{${key}}` : String(vars[key]),
  );
}

export const messages = {
  en: {
    title: "weights-ledger — local AI model disk ledger (read-only)",
    readOnlyNote:
      "Read-only: nothing was deleted, moved, or modified. Commands below are suggestions for you to run yourself.",
    usage: `Usage: weights-ledger [options] [extra-dir ...]

Scans Ollama, Hugging Face, LM Studio and ComfyUI model folders and tells
you, in plain language, what each model really costs on disk — including
how much deleting it would actually give back when layers are shared.
Read-only: it never deletes or modifies anything.

Options:
  --ollama-dir <path>     Ollama models dir (default: $OLLAMA_MODELS or ~/.ollama/models)
  --hf-dir <path>         Hugging Face hub cache (default: ~/.cache/huggingface/hub)
  --lmstudio-dir <path>   LM Studio models dir (default: ~/.lmstudio/models)
  --comfyui-dir <path>    ComfyUI models dir (default: ~/ComfyUI/models)
  --path <[tool=]path>    Extra directory to scan (repeatable)
  --only <list>           Only scan these tools, comma-separated
                          (ollama,huggingface,lmstudio,comfyui,custom)
  --stale-days <n>        Flag models untouched for n days (default: 90)
  --min-duplicate-mb <n>  Ignore duplicate candidates smaller than n MB (default: 1)
  --full-hash             Hash whole files for duplicates (default: 3x64KiB samples)
  --top <n>               Max rows per section (default: 15)
  --json                  Machine-readable JSON output
  --csv                   CSV ledger export (tools, models, repos, waste)
  --html                  Self-contained HTML report (save and open in a browser)
  --lang <en|zh>          Report language (default: system language)
  --strict                Exit 1 when reclaimable waste is found
  --no-color              Disable colored output
  -h, --help              Show this help
  -v, --version           Show version

Exit codes: 0 ok · 1 waste found with --strict · 2 could not run`,
    noDirs:
      "No model directories found. Pass --ollama-dir/--hf-dir/... or an extra directory to scan.",
    unknownOption: "Unknown option: {arg}",
    badLang: '--lang must be "en" or "zh", got "{lang}"',
    sectionTools: "Disk by tool",
    toolMissing: "not found, skipped",
    toolModels: "{count} model(s)",
    toolFiles: "{count} model file(s)",
    sectionOllama: "Ollama models — what deleting each one really gives back",
    ollamaLine:
      "{name}  total {total} · deleting frees {reclaimable} · shared layers kept {shared}",
    ollamaSharedNote:
      "Shared layers are not double-counted: if two models share a layer, deleting one does not free it. That is why \"frees\" can be far smaller than the model size `ollama list` shows.",
    ollamaMissing: "⚠ {name}: {count} layer blob(s) missing on disk — the model is broken, re-pull it.",
    staleTag: "untouched {days}+ days",
    suggestRemove: "If you no longer use it: {command}  (frees {size})",
    sectionHf: "Hugging Face repos — what deleting each one really gives back",
    hfLine:
      "{name}  total {total} · deleting frees {reclaimable} · {revisions} revision(s)",
    hfRevisionLine:
      "revision {revision}: dropping it frees {reclaimable} · shared with other revisions {shared}",
    hfOrphanLine: "orphan blobs no snapshot references: {size}",
    hfNote:
      "Blobs are per-repo copies, so removing a repo frees its whole folder. Blobs shared between revisions of the same repo are only freed when the last revision referencing them goes.",
    sectionByQuant: "Usage by quantization",
    sectionByFamily: "Usage by model family",
    summaryRow: "{name}: {size} · {count} item(s)",
    summaryNote:
      "Grouped by name heuristics; Ollama models count their full total, so layers shared between models appear under each. Unknown/other means the name carried no recognizable tag.",
    sectionOrphans: "Orphan Ollama blobs (no installed model references them)",
    orphanNote:
      "These are leftovers, usually from removed models or interrupted pulls. Ollama has no built-in prune; after double-checking no pull is running, these files can be removed manually.",
    sectionPartials: "Interrupted downloads (partial files)",
    partialNote:
      "Partial files from interrupted downloads. They serve no model; resume the download or remove them manually.",
    sectionDuplicates: "Same model downloaded more than once",
    duplicateLine: "{size} each × {count} copies — {waste} wasted",
    duplicateSampled:
      "Matched by size + sampled hash (head/middle/tail). Re-run with --full-hash to verify byte-for-byte before deleting a copy.",
    sectionStale: "Long-unused model files",
    staleNote: "Not touched in {days}+ days (by file mtime — a hint, not proof of disuse).",
    sectionSummary: "Summary",
    summaryTotal: "Total model disk usage: {size}",
    summaryReclaimable:
      "Provably reclaimable (orphans + HF orphan blobs + partials + duplicate copies): {size}",
    summaryStaleOllama:
      "Plus {size} if you remove the long-unused Ollama models listed above.",
    summaryClean: "No orphans, partials, or duplicate copies found. Your ledger is clean.",
    moreRows: "… and {count} more (use --top to see more)",
    daysAgo: "{days} days ago",
  },
  zh: {
    title: "weights-ledger — 本地 AI 模型磁盘账本（只读）",
    readOnlyNote:
      "只读扫描：没有删除、移动或修改任何文件。下面出现的命令只是建议，要不要执行由你决定。",
    usage: `用法：weights-ledger [选项] [额外目录 ...]

扫描 Ollama、Hugging Face、LM Studio、ComfyUI 的模型目录，用人话告诉你
每个模型在磁盘上到底占多少——包括共享层存在时，删掉它到底能释放多少。
只读：绝不删除或修改任何文件。

选项：
  --ollama-dir <路径>     Ollama 模型目录（默认：$OLLAMA_MODELS 或 ~/.ollama/models）
  --hf-dir <路径>         Hugging Face 缓存（默认：~/.cache/huggingface/hub）
  --lmstudio-dir <路径>   LM Studio 模型目录（默认：~/.lmstudio/models）
  --comfyui-dir <路径>    ComfyUI 模型目录（默认：~/ComfyUI/models）
  --path <[工具=]路径>    追加扫描的目录（可重复）
  --only <列表>           只扫这些工具，逗号分隔
                          (ollama,huggingface,lmstudio,comfyui,custom)
  --stale-days <天数>     超过多少天没动算长期未用（默认：90）
  --min-duplicate-mb <n>  小于 n MB 的文件不查重复（默认：1）
  --full-hash             重复检测时全文件哈希（默认：头/中/尾各 64KiB 抽样）
  --top <n>               每节最多显示行数（默认：15）
  --json                  输出机器可读的 JSON
  --csv                   导出 CSV 账本（工具、模型、仓库、浪费项）
  --html                  导出自包含 HTML 报告（存下来用浏览器打开）
  --lang <en|zh>          报告语言（默认：跟随系统）
  --strict                发现可回收浪费时以退出码 1 结束
  --no-color              关闭彩色输出
  -h, --help              显示帮助
  -v, --version           显示版本

退出码：0 正常 · 1 加 --strict 且发现浪费 · 2 无法运行`,
    noDirs:
      "没有找到任何模型目录。请用 --ollama-dir/--hf-dir/... 指定，或传入一个要扫描的目录。",
    unknownOption: "未知选项：{arg}",
    badLang: '--lang 只能是 "en" 或 "zh"，收到的是 "{lang}"',
    sectionTools: "各工具占用",
    toolMissing: "未找到，跳过",
    toolModels: "{count} 个模型",
    toolFiles: "{count} 个模型文件",
    sectionOllama: "Ollama 模型 — 删掉每个到底能释放多少",
    ollamaLine:
      "{name}  总大小 {total} · 删掉释放 {reclaimable} · 共享层保留 {shared}",
    ollamaSharedNote:
      "共享层不重复计数：两个模型共用一层时，删掉其中一个并不会释放那一层。所以「释放」可能远小于 `ollama list` 显示的模型大小。",
    ollamaMissing: "⚠ {name}：有 {count} 个层文件在磁盘上缺失——模型已损坏，需要重新拉取。",
    staleTag: "{days} 天以上没动过",
    suggestRemove: "如果不用了可以执行：{command}（释放 {size}）",
    sectionHf: "Hugging Face 仓库 — 删掉每个到底能释放多少",
    hfLine:
      "{name}  总大小 {total} · 删掉释放 {reclaimable} · {revisions} 个版本",
    hfRevisionLine:
      "版本 {revision}：删掉释放 {reclaimable} · 与其他版本共享 {shared}",
    hfOrphanLine: "没有任何 snapshot 引用的孤儿 blob：{size}",
    hfNote:
      "blob 是每个仓库各自的副本，删仓库能释放整个文件夹。同一仓库多个版本共享的 blob，要等最后一个引用它的版本删掉才会释放。",
    sectionByQuant: "按量化等级汇总",
    sectionByFamily: "按模型家族汇总",
    summaryRow: "{name}：{size} · {count} 项",
    summaryNote:
      "按名称启发式分组；Ollama 模型按总大小计，模型间共享的层会在每个模型下都出现。unknown/other 表示名称里没有可识别的标签。",
    sectionOrphans: "Ollama 孤儿 blob（没有任何已装模型引用）",
    orphanNote:
      "通常是删模型或中断拉取留下的残留。Ollama 没有内置清理命令；确认没有正在进行的拉取后，可以手动删除这些文件。",
    sectionPartials: "中断下载的 partial 残留",
    partialNote: "下载中断留下的残文件，不属于任何模型；可以续传，或手动删除。",
    sectionDuplicates: "同一个模型被重复下载",
    duplicateLine: "每份 {size} × {count} 份 — 浪费 {waste}",
    duplicateSampled:
      "按大小 + 抽样哈希（头/中/尾）匹配。删副本前可加 --full-hash 做全文件校验。",
    sectionStale: "长期未用的模型文件",
    staleNote: "{days} 天以上没动过（按文件修改时间判断，只是提示，不等于确定没在用）。",
    sectionSummary: "汇总",
    summaryTotal: "模型总占用：{size}",
    summaryReclaimable: "确定可回收（孤儿 + HF 孤儿 blob + partial + 重复副本）：{size}",
    summaryStaleOllama: "另外，删掉上面长期未用的 Ollama 模型还能再释放 {size}。",
    summaryClean: "没有发现孤儿、partial 或重复副本，账本很干净。",
    moreRows: "… 还有 {count} 条（用 --top 显示更多）",
    daysAgo: "{days} 天前",
  },
};
