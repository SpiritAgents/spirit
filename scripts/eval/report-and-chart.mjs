import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { CODE_MODE_EVAL_MODELS, defaultEvalModels } from "./models.mjs";
import { CODE_MODE_EVAL_SCENARIOS, defaultEvalScenarios } from "./scenarios.mjs";

const FALLBACK_MODEL_COLORS = [
  "#059669",
  "#2563EB",
  "#D97706",
  "#DC2626",
  "#7C3AED",
  "#0284C7",
  "#0D9488",
];

export async function generateEvalReportAndCharts(outputDir) {
  const jsonlPath = path.join(outputDir, "results.jsonl");
  const raw = existsSync(jsonlPath) ? await readFile(jsonlPath, "utf8") : "";
  const latestByCell = new Map();
  for (const line of raw.split(/\r?\n/u)) {
    if (!line.trim()) continue;
    try {
      const rec = JSON.parse(line);
      if (rec.cellId) latestByCell.set(rec.cellId, rec);
    } catch {
      // skip malformed line
    }
  }
  const records = [...latestByCell.values()];

  const summary = aggregateSummary(records);
  const reportMd = renderMarkdownReport(records, summary);
  const svg = renderScoreChartSvg(summary);

  const reportPath = path.join(outputDir, "report.md");
  const summaryPath = path.join(outputDir, "summary.json");
  const svgPath = path.join(outputDir, "score-chart.svg");
  const pngPath = path.join(outputDir, "score-chart.png");

  await writeFile(reportPath, reportMd, "utf8");
  await writeFile(summaryPath, JSON.stringify(summary, null, 2), "utf8");
  await writeFile(svgPath, svg, "utf8");

  let renderedPngPath;
  try {
    const { default: sharp } = await import("sharp");
    await sharp(Buffer.from(svg, "utf8"), { density: 180 }).png().toFile(pngPath);
    renderedPngPath = pngPath;
  } catch {
    // sharp optional; SVG always generated cleanly.
  }

  return { reportPath, summaryPath, svgPath, pngPath: renderedPngPath, summary };
}

function avg(values) {
  if (values.length === 0) return 0;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

function resolveModelsForSummary(records) {
  if (records.length === 0) {
    return defaultEvalModels();
  }
  const seenIds = new Set(records.map((r) => r.modelId).filter(Boolean));
  const ordered = CODE_MODE_EVAL_MODELS.filter((m) => seenIds.has(m.id));
  const knownIds = new Set(ordered.map((m) => m.id));
  let extraIdx = 0;
  for (const rec of records) {
    if (!rec.modelId || knownIds.has(rec.modelId)) continue;
    knownIds.add(rec.modelId);
    ordered.push({
      id: rec.modelId,
      label: rec.modelLabel ?? rec.modelId,
      shortLabel: rec.modelLabel ?? rec.modelId,
      effort: rec.effort ?? undefined,
      color: FALLBACK_MODEL_COLORS[extraIdx++ % FALLBACK_MODEL_COLORS.length],
    });
  }
  return ordered;
}

function resolveScenariosForSummary(records) {
  if (records.length === 0) {
    return defaultEvalScenarios();
  }
  const seenIds = new Set(records.map((r) => r.scenarioId).filter(Boolean));
  const ordered = CODE_MODE_EVAL_SCENARIOS.filter((s) => seenIds.has(s.id));
  const knownIds = new Set(ordered.map((s) => s.id));
  for (const rec of records) {
    if (!rec.scenarioId || knownIds.has(rec.scenarioId)) continue;
    knownIds.add(rec.scenarioId);
    ordered.push({
      id: rec.scenarioId,
      category: rec.scenarioCategory ?? "custom",
    });
  }
  return ordered;
}

function summarizeGroup(group) {
  return {
    count: group.length,
    avgScore: round2(avg(group.map((r) => r.score ?? 0))),
    passRate: round2(avg(group.map((r) => (r.passed ? 100 : 0)))),
    avgDurationSec: round2(avg(group.map((r) => (r.metrics?.durationMs ?? 0) / 1000))),
    avgRounds: round2(avg(group.map((r) => r.metrics?.llmRounds ?? 0))),
    avgExecuteCalls: round2(avg(group.map((r) => r.metrics?.executeCalls ?? 0))),
    avgToolCalls: round2(avg(group.map((r) => r.metrics?.toolCalls ?? 0))),
    avgFailedTools: round2(avg(group.map((r) => r.metrics?.failedToolCalls ?? 0))),
    failedToolCalls: group.reduce((s, r) => s + (r.metrics?.failedToolCalls ?? 0), 0),
    syntaxErrors: group.reduce((s, r) => s + (r.metrics?.syntaxErrors ?? 0), 0),
    runtimeErrors: group.reduce((s, r) => s + (r.metrics?.runtimeErrors ?? 0), 0),
    editMismatchErrors: group.reduce((s, r) => s + (r.metrics?.editMismatchErrors ?? 0), 0),
    totalCostUsd: round4(group.reduce((s, r) => s + (r.metrics?.costUsd ?? 0), 0)),
    avgCostUsd: round4(avg(group.map((r) => r.metrics?.costUsd ?? 0))),
    avgInputTokens: Math.round(avg(group.map((r) => r.metrics?.inputTokens ?? 0))),
    avgCachedInputTokens: Math.round(avg(group.map((r) => r.metrics?.cachedInputTokens ?? 0))),
    avgOutputTokens: Math.round(avg(group.map((r) => r.metrics?.outputTokens ?? 0))),
    avgReasoningTokens: Math.round(avg(group.map((r) => r.metrics?.reasoningTokens ?? 0))),
    avgReasoningChars: Math.round(avg(group.map((r) => r.metrics?.reasoningChars ?? 0))),
  };
}

function aggregateSummary(records) {
  const models = resolveModelsForSummary(records);
  const scenarios = resolveScenariosForSummary(records);
  const overall = summarizeGroup(records);

  const byModel = {};
  for (const model of models) {
    const group = records.filter((r) => r.modelId === model.id);
    byModel[model.id] = {
      label: model.label,
      shortLabel: model.shortLabel ?? model.label,
      effort: model.effort ?? null,
      color: model.color ?? "#10B981",
      ...summarizeGroup(group),
    };
  }

  const byScenario = {};
  for (const scenario of scenarios) {
    const group = records.filter((r) => r.scenarioId === scenario.id);
    byScenario[scenario.id] = {
      category: scenario.category ?? "general",
      ...summarizeGroup(group),
    };
  }

  return {
    totalRuns: records.length,
    totalCostUsd: overall.totalCostUsd,
    models: models.map((m) => ({
      id: m.id,
      label: m.label,
      shortLabel: m.shortLabel ?? m.label,
      effort: m.effort ?? null,
      color: m.color ?? "#10B981",
    })),
    scenarios: scenarios.map((s) => ({
      id: s.id,
      category: s.category ?? "general",
    })),
    overall,
    byModel,
    byScenario,
  };
}

function renderMarkdownReport(records, summary) {
  const o = summary.overall;
  const lines = [
    "# Spirit Code Mode 生产评测报告",
    "",
    `- **样本总数**：${summary.totalRuns} runs（${summary.models.length} 模型 × ${summary.scenarios.length} 场景）`,
    `- **总计 API 支出**：$${summary.totalCostUsd.toFixed(4)}`,
    "",
    "## 一、总体概览",
    "",
    "| 指标面 | 平均分 (/100) | 满分通过率 (Pass@1) | 平均耗时 (s) | 平均 LLM 轮次 | 平均 Execute 次 | 平均工具调用 | 失败工具/次 | JS 语法错 | JS 运行时错 | 编辑失配错 | 总费用 ($) | 单题均费 ($) | 平均推理字数 |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    `| **Code Mode** | ${o.avgScore} | ${o.passRate}% | ${o.avgDurationSec} | ${o.avgRounds} | ${o.avgExecuteCalls} | ${o.avgToolCalls} | ${o.avgFailedTools} | ${o.syntaxErrors} | ${o.runtimeErrors} | ${o.editMismatchErrors} | $${o.totalCostUsd.toFixed(3)} | $${o.avgCostUsd.toFixed(4)} | ${o.avgReasoningChars} |`,
    "",
    "## 二、分模型表现对比",
    "",
    "| 模型 (Effort) | 样本数 | 平均分 (/100) | 满分通过率 (Pass@1) | 平均耗时 (s) | 平均轮次 | 平均 Execute | 平均工具调用 | 失败工具 | JS 语法错 | JS 运行时错 | 总费用 ($) |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];

  for (const model of summary.models) {
    const m = summary.byModel[model.id];
    const effortTag = model.effort ? ` (${model.effort})` : "";
    lines.push(
      `| ${model.label}${effortTag} | ${m.count} | ${m.avgScore} | ${m.passRate}% | ${m.avgDurationSec} | ${m.avgRounds} | ${m.avgExecuteCalls} | ${m.avgToolCalls} | ${m.failedToolCalls} | ${m.syntaxErrors} | ${m.runtimeErrors} | $${m.totalCostUsd.toFixed(3)} |`,
    );
  }

  lines.push(
    "",
    "## 三、分场景表现对比",
    "",
    "| 场景 | 类别 | 样本数 | 平均分 (/100) | 满分通过率 (Pass@1) | 平均耗时 (s) | 平均轮次 | 平均工具调用 | 单题均费 ($) |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  );

  for (const scenario of summary.scenarios) {
    const sc = summary.byScenario[scenario.id];
    lines.push(
      `| \`${scenario.id}\` | ${scenario.category} | ${sc.count} | ${sc.avgScore} | ${sc.passRate}% | ${sc.avgDurationSec} | ${sc.avgRounds} | ${sc.avgToolCalls} | $${sc.avgCostUsd.toFixed(4)} |`,
    );
  }

  lines.push(
    "",
    "## 四、逐样本得分与错误归因明细",
    "",
    "| 模型 | 场景 | 分数 | 耗时 (s) | 轮次 | Execute | 工具调用 | 失败数 | 费用 ($) | Reasoning 段数 | 状态/摘要 |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |",
  );

  for (const r of records) {
    const note = r.error
      ? `ERR: ${r.error.slice(0, 80)}`
      : (r.checks ?? [])
          .filter((c) => !c.passed)
          .map((c) => `${c.id}:${c.points}/${c.maxPoints}`)
          .join(", ") || "ALL PASS";
    lines.push(
      `| ${r.modelLabel ?? r.modelId} | ${r.scenarioId} | ${r.score} | ${((r.metrics?.durationMs ?? 0) / 1000).toFixed(1)} | ${r.metrics?.llmRounds ?? 0} | ${r.metrics?.executeCalls ?? 0} | ${r.metrics?.toolCalls ?? 0} | ${r.metrics?.failedToolCalls ?? 0} | $${(r.metrics?.costUsd ?? 0).toFixed(4)} | ${r.metrics?.reasoningSegmentsCount ?? 0} | ${note.replaceAll("|", "/")} |`,
    );
  }

  return `${lines.join("\n")}\n`;
}

function renderScoreChartSvg(summary) {
  const width = 1280;
  const height = 820;
  const o = summary.overall;

  // Panel 1 (Top): Per-Model Mean Score Bar Chart + Overall Mean Line
  const p1 = { x: 90, y: 105, w: 680, h: 280 };
  const yForScore = (score) => p1.y + p1.h - (Math.max(0, Math.min(100, score)) / 100) * p1.h;

  const gridLines = [0, 20, 40, 60, 80, 100]
    .map((tick) => {
      const y = yForScore(tick);
      return `<line x1="${p1.x}" y1="${y}" x2="${p1.x + p1.w}" y2="${y}" stroke="#E2E8F0" stroke-width="1" />
      <text x="${p1.x - 14}" y="${y + 4}" text-anchor="end" font-size="12" fill="#64748B">${tick}</text>`;
    })
    .join("\n");

  const modelCount = Math.max(1, summary.models.length);
  const modelSlotWidth = p1.w / modelCount;
  const modelBarWidth = Math.min(68, Math.max(24, Math.floor(modelSlotWidth * 0.52)));
  const modelBars = summary.models
    .map((model, idx) => {
      const stats = summary.byModel[model.id];
      const val = stats?.avgScore ?? 0;
      const center = p1.x + idx * modelSlotWidth + modelSlotWidth / 2;
      const bx = center - modelBarWidth / 2;
      const by = yForScore(val);
      const bh = Math.max(1, p1.y + p1.h - by);
      const effortText = model.effort ? ` (${model.effort})` : "";
      return `<rect x="${bx}" y="${by}" width="${modelBarWidth}" height="${bh}" rx="6" fill="${model.color}" />
      <text x="${center}" y="${by - 8}" text-anchor="middle" font-size="12" font-weight="700" fill="${model.color}">${val.toFixed(1)}</text>
      <text x="${center}" y="${p1.y + p1.h + 22}" text-anchor="middle" font-size="11.5" font-weight="600" fill="#1E293B">${escapeXml(model.shortLabel)}</text>
      <text x="${center}" y="${p1.y + p1.h + 38}" text-anchor="middle" font-size="10" fill="#64748B">${escapeXml(`${stats?.passRate ?? 0}% pass${effortText}`)}</text>`;
    })
    .join("\n");

  const meanY = yForScore(o.avgScore);
  const meanLine = `<line x1="${p1.x}" y1="${meanY}" x2="${p1.x + p1.w}" y2="${meanY}" stroke="#0F172A" stroke-width="2.5" stroke-dasharray="6 5" />
    <text x="${p1.x + p1.w + 8}" y="${meanY + 4}" font-size="11.5" font-weight="700" fill="#0F172A">Mean ${o.avgScore.toFixed(1)}</text>`;

  // KPI cards (Top Right)
  const kpiRows = [
    { label: "Mean Score", value: `${o.avgScore.toFixed(1)} / 100`, accent: "#10B981" },
    { label: "Pass@1 Rate", value: `${o.passRate.toFixed(1)}% (${summary.totalRuns} runs)`, accent: "#059669" },
    { label: "Avg Duration / Rounds", value: `${o.avgDurationSec.toFixed(1)}s  |  ${o.avgRounds.toFixed(1)} rounds`, accent: "#2563EB" },
    { label: "Avg Execute / Tools", value: `${o.avgExecuteCalls.toFixed(1)} exec  |  ${o.avgToolCalls.toFixed(1)} tools`, accent: "#7C3AED" },
    { label: "Errors (Syn / Run / Edit)", value: `${o.syntaxErrors} / ${o.runtimeErrors} / ${o.editMismatchErrors}`, accent: "#DC2626" },
    { label: "Spend (Total / Avg)", value: `$${o.totalCostUsd.toFixed(3)}  |  $${o.avgCostUsd.toFixed(4)}/run`, accent: "#D97706" },
  ];
  const kpiCards = kpiRows
    .map((row, idx) => {
      const y = 105 + idx * 46;
      return `<rect x="855" y="${y}" width="380" height="38" rx="6" fill="#F8FAFC" stroke="#CBD5E1" />
      <rect x="855" y="${y}" width="5" height="38" rx="2" fill="${row.accent}" />
      <text x="872" y="${y + 23}" font-size="12" font-weight="700" fill="#334155">${escapeXml(row.label)}</text>
      <text x="1220" y="${y + 23}" text-anchor="end" font-size="12" font-weight="600" fill="#0F172A">${escapeXml(row.value)}</text>`;
    })
    .join("\n");

  // Panel 2 (Bottom): Per-Scenario Mean Score Bar Chart
  const p2 = { x: 90, y: 485, w: 1140, h: 255 };
  const y2ForScore = (score) => p2.y + p2.h - (Math.max(0, Math.min(100, score)) / 100) * p2.h;
  const grid2 = [0, 25, 50, 75, 100]
    .map((tick) => {
      const y = y2ForScore(tick);
      return `<line x1="${p2.x}" y1="${y}" x2="${p2.x + p2.w}" y2="${y}" stroke="#E2E8F0" stroke-width="1" />
      <text x="${p2.x - 14}" y="${y + 4}" text-anchor="end" font-size="11" fill="#64748B">${tick}</text>`;
    })
    .join("\n");

  const scenarioCount = Math.max(1, summary.scenarios.length);
  const slotWidth = p2.w / scenarioCount;
  const barWidth = Math.min(72, Math.max(24, Math.floor(slotWidth * 0.48)));
  const scenarioBars = summary.scenarios
    .map((sc, sIdx) => {
      const stats = summary.byScenario[sc.id];
      const val = stats?.avgScore ?? 0;
      const labelCenter = p2.x + sIdx * slotWidth + slotWidth / 2;
      const bx = labelCenter - barWidth / 2;
      const by = y2ForScore(val);
      const bh = Math.max(1, p2.y + p2.h - by);
      const shortId = sc.id.length > 26 ? `${sc.id.slice(0, 25)}…` : sc.id;
      return `<rect x="${bx}" y="${by}" width="${barWidth}" height="${bh}" rx="5" fill="#10B981" />
      <text x="${labelCenter}" y="${by - 7}" text-anchor="middle" font-size="11.5" font-weight="700" fill="#0F172A">${val.toFixed(1)}</text>
      <text x="${labelCenter}" y="${p2.y + p2.h + 22}" text-anchor="middle" font-size="11.5" font-weight="600" fill="#1E293B">${escapeXml(sc.category)}</text>
      <text x="${labelCenter}" y="${p2.y + p2.h + 38}" text-anchor="middle" font-size="10" fill="#64748B">${escapeXml(shortId)}</text>
      <text x="${labelCenter}" y="${p2.y + p2.h + 52}" text-anchor="middle" font-size="9.5" fill="#94A3B8">${escapeXml(`${stats?.avgDurationSec ?? 0}s | ${stats?.avgRounds ?? 0}r`)}</text>`;
    })
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <rect width="100%" height="100%" fill="#FFFFFF" />
  <text x="90" y="42" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif" font-size="22" font-weight="700" fill="#0F172A">Spirit Code Mode Evaluation (${summary.totalRuns} Runs)</text>
  <text x="90" y="66" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif" font-size="13" fill="#475569">Real Spirit Harness | macOS sandbox-exec isolated | ${summary.models.length} Models × ${summary.scenarios.length} Scenarios</text>
  <g font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
    <text x="90" y="92" font-size="14" font-weight="700" fill="#0F172A">Per-Model Mean Score</text>
    ${gridLines}
    ${modelBars}
    ${meanLine}
    ${kpiCards}
    <text x="90" y="462" font-size="15" font-weight="700" fill="#0F172A">Per-Scenario Mean Score Breakdown (Code Mode)</text>
    ${grid2}
    ${scenarioBars}
  </g>
</svg>
`;
}

function escapeXml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function round4(n) {
  return Math.round(n * 10000) / 10000;
}

// Allow standalone regeneration: `node scripts/eval/report-and-chart.mjs <outputDir>`
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const dir = process.argv[2];
  if (!dir) {
    console.error("Usage: node scripts/eval/report-and-chart.mjs <outputDir>");
    process.exit(1);
  }
  void generateEvalReportAndCharts(path.resolve(dir)).then((out) => {
    console.log("Regenerated:", out);
  });
}
