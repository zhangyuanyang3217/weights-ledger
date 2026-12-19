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

function csvCell(value) {
  const s = String(value ?? "");
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// Flat ledger export: one row per tool / model / repo / waste item, with
// raw byte counts so spreadsheets can sort and sum honestly.
export function renderCsv(result) {
  const rows = [
    ["section", "name", "tool", "total_bytes", "reclaimable_bytes", "shared_bytes", "detail"],
  ];
  for (const tool of result.tools) {
    rows.push(["tool", tool.tool, tool.tool, tool.totalBytes, "", "", tool.dir]);
  }
  if (result.ollama) {
    for (const model of result.ollama.models) {
      rows.push([
        "ollama_model", model.name, "ollama",
        model.totalBytes, model.reclaimableBytes, model.sharedBytes,
        model.suggestedCommand,
      ]);
    }
    for (const orphan of result.ollama.orphans) {
      rows.push(["orphan_blob", orphan.name, "ollama", orphan.size, orphan.size, 0, orphan.path]);
    }
  }
  if (result.huggingface) {
    for (const repo of result.huggingface.repos) {
      rows.push([
        "hf_repo", repo.repoId, "huggingface",
        repo.totalBytes, repo.reclaimableBytes, 0,
        repo.suggestedCommand || repo.dir,
      ]);
      for (const rev of repo.revisions) {
        rows.push([
          "hf_revision", `${repo.repoId}@${rev.revision}`, "huggingface",
          "", rev.reclaimableBytes, rev.sharedBytes, repo.dir,
        ]);
      }
      for (const orphan of repo.orphans) {
        rows.push(["hf_orphan_blob", orphan.name, "huggingface", orphan.size, orphan.size, 0, orphan.path]);
      }
    }
  }
  for (const partial of result.partials) {
    rows.push(["partial", partial.name, partial.tool, partial.size, partial.size, 0, partial.path]);
  }
  for (const group of result.duplicates) {
    rows.push([
      "duplicate_group", group.hash, group.files.map((f) => f.tool).join("+"),
      group.size * group.files.length, group.wasteBytes, group.size,
      group.files.map((f) => f.path).join(" | "),
    ]);
  }
  if (result.summary) {
    for (const row of result.summary.byQuant) {
      rows.push(["by_quant", row.name, "", row.bytes, "", "", `${row.count} item(s)`]);
    }
    for (const row of result.summary.byFamily) {
      rows.push(["by_family", row.name, "", row.bytes, "", "", `${row.count} item(s)`]);
    }
  }
  rows.push(["summary", "total", "", result.totals.totalBytes, result.totals.reclaimableBytes, "", ""]);
  return rows.map((r) => r.map(csvCell).join(",")).join("\n") + "\n";
}

function escapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// Self-contained HTML report: inline CSS, no scripts, no external assets,
// so it can be saved and shared as a single file.
export function renderHtml(result, lang) {
  const t = messages[lang];
  const table = (headers, rows) =>
    `<table><thead><tr>${headers.map((h) => `<th>${escapeHtml(h)}</th>`).join("")}</tr></thead>` +
    `<tbody>${rows
      .map((r) => `<tr>${r.map((c) => `<td>${escapeHtml(c)}</td>`).join("")}</tr>`)
      .join("")}</tbody></table>`;

  const sections = [];
  sections.push(
    `<h2>${escapeHtml(t.sectionTools)}</h2>` +
      table(
        ["Tool", "Size", "Path"],
        result.tools.map((tool) => [
          TOOL_LABELS[tool.tool] || tool.tool,
          tool.exists ? formatBytes(tool.totalBytes) : t.toolMissing,
          tool.dir,
        ]),
      ),
  );
  if (result.ollama && result.ollama.models.length > 0) {
    sections.push(
      `<h2>${escapeHtml(t.sectionOllama)}</h2>` +
        table(
          ["Model", "Total", "Deleting frees", "Shared kept"],
          result.ollama.models.map((m) => [
            m.name,
            formatBytes(m.totalBytes),
            formatBytes(m.reclaimableBytes),
            formatBytes(m.sharedBytes),
          ]),
        ),
    );
  }
  if (result.huggingface && result.huggingface.repos.length > 0) {
    sections.push(
      `<h2>${escapeHtml(t.sectionHf)}</h2>` +
        table(
          ["Repo", "Total", "Deleting frees", "Orphan blobs", "Revisions"],
          result.huggingface.repos.map((r) => [
            r.repoId,
            formatBytes(r.totalBytes),
            formatBytes(r.reclaimableBytes),
            formatBytes(r.orphanBytes),
            String(r.revisions.length),
          ]),
        ),
    );
  }
  if (result.summary) {
    const summaryTable = (title, rows) =>
      `<h2>${escapeHtml(title)}</h2>` +
      table(
        ["Name", "Size", "Items"],
        rows.map((r) => [r.name, formatBytes(r.bytes), String(r.count)]),
      );
    sections.push(summaryTable(t.sectionByQuant, result.summary.byQuant));
    sections.push(summaryTable(t.sectionByFamily, result.summary.byFamily));
  }
  if (result.duplicates.length > 0) {
    sections.push(
      `<h2>${escapeHtml(t.sectionDuplicates)} — ${formatBytes(result.duplicateWasteBytes)}</h2>` +
        table(
          ["Each", "Copies", "Wasted", "Paths"],
          result.duplicates.map((g) => [
            formatBytes(g.size),
            String(g.files.length),
            formatBytes(g.wasteBytes),
            g.files.map((f) => f.path).join(" | "),
          ]),
        ),
    );
  }
  if (result.partials.length > 0) {
    sections.push(
      `<h2>${escapeHtml(t.sectionPartials)} — ${formatBytes(result.totals.partialBytes)}</h2>` +
        table(
          ["Size", "Tool", "Path"],
          result.partials.map((p) => [
            formatBytes(p.size),
            TOOL_LABELS[p.tool] || p.tool,
            p.path,
          ]),
        ),
    );
  }
  sections.push(
    `<h2>${escapeHtml(t.sectionSummary)}</h2><p>` +
      `${escapeHtml(format(t.summaryTotal, { size: formatBytes(result.totals.totalBytes) }))}<br>` +
      `${escapeHtml(format(t.summaryReclaimable, { size: formatBytes(result.totals.reclaimableBytes) }))}</p>`,
  );

  return `<!DOCTYPE html>
<html lang="${lang === "zh" ? "zh-CN" : "en"}">
<head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(t.title)}</title>
<style>
body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;margin:2rem auto;max-width:56rem;padding:0 1rem;color:#1a1a1a;background:#fff}
h1{font-size:1.4rem}h2{font-size:1.1rem;margin-top:2rem}
table{border-collapse:collapse;width:100%;font-size:.9rem}
th,td{border:1px solid #ddd;padding:.4rem .6rem;text-align:left;word-break:break-all}
th{background:#f5f5f5}.note{color:#555}
@media(prefers-color-scheme:dark){body{background:#111;color:#eee}th{background:#222}th,td{border-color:#333}.note{color:#aaa}}
</style></head>
<body>
<h1>📒 ${escapeHtml(t.title)}</h1>
<p class="note">${escapeHtml(t.readOnlyNote)}</p>
<p class="note">${escapeHtml(result.generatedAt)}</p>
${sections.join("\n")}
</body></html>
`;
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

  if (result.huggingface && result.huggingface.repos.length > 0) {
    lines.push(bold(t.sectionHf));
    const { shown, more } = capped(result.huggingface.repos);
    for (const repo of shown) {
      const stale = repo.stale
        ? ` · ${format(t.staleTag, { days: result.staleDays })}`
        : "";
      lines.push(
        "  " +
          format(t.hfLine, {
            name: repo.repoId,
            total: formatBytes(repo.totalBytes),
            reclaimable: formatBytes(repo.reclaimableBytes),
            revisions: repo.revisions.length,
          }) +
          stale,
      );
      if (repo.revisions.length > 1) {
        for (const rev of repo.revisions) {
          lines.push(
            "    " +
              format(t.hfRevisionLine, {
                revision: rev.revision,
                reclaimable: formatBytes(rev.reclaimableBytes),
                shared: formatBytes(rev.sharedBytes),
              }),
          );
        }
      }
      if (repo.orphanBytes > 0) {
        lines.push(
          "    " + format(t.hfOrphanLine, { size: formatBytes(repo.orphanBytes) }),
        );
      }
      if (repo.stale && repo.suggestedCommand) {
        lines.push(
          "    " +
            format(t.suggestRemove, {
              command: repo.suggestedCommand,
              size: formatBytes(repo.reclaimableBytes),
            }),
        );
      }
    }
    moreLine(more);
    lines.push(dim(`  ${t.hfNote}`));
    lines.push("");
  }

  if (result.summary) {
    const summarySection = (title, rows) => {
      if (rows.length === 0) return;
      lines.push(bold(title));
      for (const row of rows.slice(0, top)) {
        lines.push(
          "  " +
            format(t.summaryRow, {
              name: row.name,
              size: formatBytes(row.bytes),
              count: row.count,
            }),
        );
      }
      lines.push("");
    };
    summarySection(t.sectionByQuant, result.summary.byQuant);
    summarySection(t.sectionByFamily, result.summary.byFamily);
    lines.push(dim(`  ${t.summaryNote}`));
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
