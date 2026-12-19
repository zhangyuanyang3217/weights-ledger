# 📒 weights-ledger

[![npm](https://img.shields.io/npm/v/weights-ledger)](https://www.npmjs.com/package/weights-ledger)
[![test](https://github.com/zhangyuanyang3217/weights-ledger/actions/workflows/test.yml/badge.svg)](https://github.com/zhangyuanyang3217/weights-ledger/actions/workflows/test.yml)
[![license](https://img.shields.io/npm/l/weights-ledger)](LICENSE)

**本地 AI 模型的只读磁盘账本。** 扫描 Ollama、Hugging Face、LM Studio、ComfyUI 的模型目录，用人话告诉你每个模型在磁盘上到底占多少，以及**删掉它到底能释放多少**。

[English](README.md)

本地大模型最常见的磁盘悬案：`ollama list` 显示模型 4.7 GB，你删了它，只回来 900 MB。原因是共享层——多个模型引用同一个 blob。通用磁盘清理器答不了这个问题，因为它们不读 Ollama 的 manifest。weights-ledger 把账算清楚：

- **每个 Ollama 模型精确的可释放字节数。** 解析 manifest、计算每个 blob 的引用计数，把每个模型拆成独占字节（`ollama rm` 能释放的）和共享字节（其他模型还要用的），绝不重复计数。
- **孤儿 blob 与中断下载残留。** 没有任何已装模型引用的残留 blob，加上拉取中断留下的 `-partial` / `.incomplete` 文件，大小一目了然。
- **Hugging Face 仓库精确账本。** 每个缓存仓库整体定价（blob 是各仓库自己的副本），没有 snapshot 引用的孤儿 blob 会被标出，每个 snapshot 版本还有自己的可释放数字——版本间共享的 blob 要等最后一个引用它的版本删掉才释放。长期未用的仓库会给出建议命令 `hf cache rm <仓库>`，绝不替你执行。
- **按量化等级和模型家族汇总。** 一眼看清磁盘里 Q4_K_M 占多少、Q8_0 占多少，Llama 和 Qwen 各占多少，按模型名称分组。
- **跨工具重复下载。** 同一个 GGUF 被 Ollama 拉了一次、又被 LM Studio 下了一次，按大小 + 抽样哈希（头/中/尾各 64 KiB，40 GB 的文件只读 192 KiB；`--full-hash` 可做全文件校验）匹配出来。
- **长期未用的模型。** 按修改时间提示，并给出确切的 `ollama rm …` 命令和能释放多少——只是建议，绝不替你执行。
- **永远只读。** 不删除、不移动、不修改任何文件。不联网、无遥测、零运行时依赖。它是账本，不是清理器：删什么由你决定，它只保证数字是诚实的。
- **中英双语，可导出。** `--lang zh` 中文报告，自动识别系统语言。`--json` 供脚本使用，`--csv` 导出电子表格，`--html` 导出自包含报告文件，退出码明确。

## 快速开始

需要 Node.js 18+。

```bash
# 扫描默认位置
npx weights-ledger

# 中文报告
npx weights-ledger --lang zh

# 自定义位置 / 追加目录
npx weights-ledger --ollama-dir /mnt/nas/ollama/models --path ~/models

# JSON 输出；发现可回收浪费时退出码为 1（适合 CI）
npx weights-ledger --json --strict

# 导出电子表格 / 可分享的报告
npx weights-ledger --csv > ledger.csv
npx weights-ledger --html > ledger.html
```

退出码：`0` 正常 · `1` 加 `--strict` 且发现浪费 · `2` 无法运行。

## 报告长什么样

```
📒 weights-ledger — 本地 AI 模型磁盘账本（只读）

各工具占用
  Ollama: 42.3 GB · 9 个模型 · ~/.ollama/models
  LM Studio: 18.1 GB · 4 个模型文件 · ~/.lmstudio/models

Ollama 模型 — 删掉每个到底能释放多少
  llama3.1:8b  总大小 4.70 GB · 删掉释放 4.70 GB · 共享层保留 0 B
  llama3.1:8b-instruct-q8_0  总大小 8.50 GB · 删掉释放 3.80 GB · 共享层保留 4.70 GB
  qwen2.5:14b  总大小 9.00 GB · 删掉释放 9.00 GB · 共享层保留 0 B · 90 天以上没动过
    如果不用了可以执行：ollama rm qwen2.5:14b（释放 9.00 GB）

Ollama 孤儿 blob（没有任何已装模型引用） — 2.30 GB
  ...

同一个模型被重复下载 — 4.70 GB
  每份 4.70 GB × 2 份 — 浪费 4.70 GB
    [Ollama] ~/.ollama/models/blobs/sha256-…
    [LM Studio] ~/.lmstudio/models/…/llama-3.1-8b.gguf

汇总
  模型总占用：60.4 GB
  确定可回收（孤儿 + partial + 重复副本）：7.00 GB
```

## 支持的工具与默认路径

| 工具 | 默认路径 | 覆盖方式 |
| --- | --- | --- |
| Ollama | `$OLLAMA_MODELS`、`~/.ollama/models`，Windows 上为 `%USERPROFILE%\.ollama\models` | `--ollama-dir` |
| Hugging Face | `$HF_HUB_CACHE`、`$HF_HOME/hub`、`$XDG_CACHE_HOME/huggingface/hub` 或 `~/.cache/huggingface/hub`（Windows 上为 `%USERPROFILE%\.cache\huggingface\hub`） | `--hf-dir` |
| LM Studio | `~/.lmstudio/models`（Windows 上为 `%USERPROFILE%\.lmstudio\models`），旧版的 `~/.cache/lm-studio/models` 存在时也会一起扫 | `--lmstudio-dir` |
| ComfyUI | `~/ComfyUI/models` | `--comfyui-dir` |
| 其他任意目录 | — | `--path [工具=]目录`（可重复）或位置参数 |

目录不存在只会提示跳过，不报错。不跟随符号链接（Hugging Face 的 snapshot 是指向 `blobs/` 的软链接，跟随会重复计数），硬链接到已计数文件的只算一次。

## 重复检测怎么做

1. 先按确切大小分组（`.gguf`、`.safetensors`、`.bin`、`.pt`、`.pth`、`.ckpt`、`.onnx`，以及 Ollama 的 blob）——零成本。
2. 只对同大小的候选算哈希：默认头/中/尾各抽 64 KiB，大文件也便宜；删副本前可用 `--full-hash` 全文件校验。
3. 同一 inode（硬链接）算一份，不算重复。

小于 `--min-duplicate-mb`（默认 1 MB）的文件不参与。

## 为什么不用磁盘清理器？

清理器擅长找「可以删的大文件」，但答不了「删掉这个 Ollama 模型到底能回来多少」，因为那需要读 manifest、给共享层做引用计数——而不算这笔账就手动删 blob，正是把模型删坏的常见原因。weights-ledger 只算账，给你安全的原生命令（`ollama rm …`）和标注清楚的残留清单。删不删，永远你说了算。

## 隐私

纯本地。不联网、无遥测、不写文件。唯一会读的文件内容是 Ollama 的 manifest JSON，以及重复候选文件的抽样字节（加 `--full-hash` 时为全文件）。

## 试试演示 fixture

```bash
node examples/make-fixture.js examples/demo
node bin/weights-ledger.js \
  --ollama-dir examples/demo/ollama/models \
  --lmstudio-dir examples/demo/lmstudio/models \
  --hf-dir examples/demo/huggingface/hub \
  --only ollama,lmstudio,huggingface --min-duplicate-mb 0 --lang zh
```

fixture 只有几 KB 确定性生成的假字节，按真实工具的目录结构摆放，包含共享层、孤儿、partial 和跨工具重复。

## 参与贡献

基本原则（只读、不联网、零依赖）见 [CONTRIBUTING.md](CONTRIBUTING.md)，版本历史见
[CHANGELOG.md](CHANGELOG.md)。欢迎 issue 和 PR，尤其是：

- **真实目录结构**：我们读错的工具/路径组合（贴目录形状即可，不用贴权重）。
- **误报**：被标成孤儿但其实有引用的 blob，或匹配错的重复。
- **翻译**：报告文案在 `src/i18n.js`，加一种语言就是加一份目录。

开发：

```bash
npm test
node bin/weights-ledger.js --help
```

## 许可证

MIT
