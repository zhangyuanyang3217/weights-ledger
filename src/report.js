// Text / JSON rendering for a scan result.

import { formatBytes } from "./scan.js";
import { format, messages } from "./i18n.js";

const TOOL_LABELS = {
  ollama: "Ollama",
  huggingface: "Hugging Face",
  lmstudio: "LM Studio",
  comfyui: "ComfyUI",
  custom: "Custom",
};

export function renderJson(result) {
  return JSON.stringify(result, null, 2);
}

export function renderText(result, lang, { color = false, top = 15 } = {}) {
  const t = messages[lang];
  const bold = (s) => (color ? `\x1b[1m${s}\x1b[0m` : s);
  const dim = (s) => (color ? `\x1b[2m${s}\x1b[0m` : s);
  const lines = [];
  const now = Date.parse(result.generatedAt);

  lines.push(bold(`📒 ${t.title}`));
  lines.push(dim(t.readOnlyNote));
  lines.push("");

  lines.push(bold(t.sectionTools));
  for (const tool of result.tools) {
    const label = TOOL_LABELS[tool.tool] || tool.tool;
    if (!tool.exists) {
      lines.push(`  ${label}: ${t.toolMissing} (${tool.dir})`);
      continue;
    }
    const detail =
      tool.modelCount !== undefined
        ? format(t.toolModels, { count: tool.modelCount })
        : format(t.toolFiles, { count: tool.modelFileCount ?? 0 });
    lines.push(
      `  ${label}: ${formatBytes(tool.totalBytes)} · ${detail} · ${dim(tool.dir)}`,
    );
  }
  lines.push("");

  const capped = (arr) => ({
    shown: arr.slice(0, top),
    more: Math.max(0, arr.length - top),
  });
  const moreLine = (more) => {
    if (more > 0) lines.push(`  ${dim(format(t.moreRows, { count: more }))}`);
  };

  if (result.ollama && result.ollama.models.length > 0) {
    lines.push(bold(t.sectionOllama));
    const { shown, more } = capped(result.ollama.models);
    for (const model of shown) {
      const stale = model.stale
        ? ` · ${format(t.staleTag, { days: result.staleDays })}`
        : "";
      lines.push(
        "  " +
          format(t.ollamaLine, {
            name: model.name,
            total: formatBytes(model.totalBytes),
            reclaimable: formatBytes(model.reclaimableBytes),
            shared: formatBytes(model.sharedBytes),
          }) +
          stale,
      );
      if (model.missingDigests.length > 0) {
        lines.push(
          "    " +
            format(t.ollamaMissing, {
              name: model.name,
              count: model.missingDigests.length,
            }),
        );
      }
      if (model.stale) {
        lines.push(
          "    " +
            format(t.suggestRemove, {
              command: model.suggestedCommand,
              size: formatBytes(model.reclaimableBytes),
            }),
        );
      }
    }
    moreLine(more);
    lines.push(dim(`  ${t.ollamaSharedNote}`));
    lines.push("");
  }

  if (result.ollama && result.ollama.orphans.length > 0) {
    lines.push(
      bold(
        `${t.sectionOrphans} — ${formatBytes(result.ollama.orphanBytes)}`,
      ),
    );
    const { shown, more } = capped(result.ollama.orphans);
    for (const orphan of shown) {
      lines.push(`  ${formatBytes(orphan.size)}  ${orphan.path}`);
    }
    moreLine(more);
    lines.push(dim(`  ${t.orphanNote}`));
    lines.push("");
  }

  if (result.partials.length > 0) {
    lines.push(
      bold(`${t.sectionPartials} — ${formatBytes(result.totals.partialBytes)}`),
    );
    const { shown, more } = capped(result.partials);
    for (const partial of shown) {
      lines.push(
        `  ${formatBytes(partial.size)}  [${TOOL_LABELS[partial.tool] || partial.tool}] ${partial.path}`,
      );
    }
    moreLine(more);
    lines.push(dim(`  ${t.partialNote}`));
    lines.push("");
  }

  if (result.duplicates.length > 0) {
    lines.push(
      bold(
        `${t.sectionDuplicates} — ${formatBytes(result.duplicateWasteBytes)}`,
      ),
    );
    const { shown, more } = capped(result.duplicates);
    let anySampled = false;
    for (const group of shown) {
      anySampled = anySampled || group.sampled;
      lines.push(
        "  " +
          format(t.duplicateLine, {
            size: formatBytes(group.size),
            count: group.files.length,
            waste: formatBytes(group.wasteBytes),
          }),
      );
      for (const file of group.files) {
        lines.push(
          `    [${TOOL_LABELS[file.tool] || file.tool}] ${file.path}`,
        );
      }
    }
    moreLine(more);
    if (anySampled) lines.push(dim(`  ${t.duplicateSampled}`));
    lines.push("");
  }

  if (result.staleFiles.length > 0) {
    lines.push(bold(t.sectionStale));
    const { shown, more } = capped(result.staleFiles);
    for (const file of shown) {
      const days = Math.floor((now - file.mtimeMs) / 86400000);
      lines.push(
        `  ${formatBytes(file.size)}  [${TOOL_LABELS[file.tool] || file.tool}] ${file.path} (${format(t.daysAgo, { days })})`,
      );
    }
    moreLine(more);
    lines.push(dim(`  ${format(t.staleNote, { days: result.staleDays })}`));
    lines.push("");
  }

  lines.push(bold(t.sectionSummary));
  lines.push(
    `  ${format(t.summaryTotal, { size: formatBytes(result.totals.totalBytes) })}`,
  );
  if (result.totals.reclaimableBytes > 0) {
    lines.push(
      `  ${format(t.summaryReclaimable, { size: formatBytes(result.totals.reclaimableBytes) })}`,
    );
  } else {
    lines.push(`  ${t.summaryClean}`);
  }
  if (result.totals.staleOllamaReclaimableBytes > 0) {
    lines.push(
      `  ${format(t.summaryStaleOllama, { size: formatBytes(result.totals.staleOllamaReclaimableBytes) })}`,
    );
  }

  return lines.join("\n");
}
