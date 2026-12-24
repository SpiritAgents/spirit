import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { product } from "@spiritagent/product";

import { defaultEvalModels, EVAL_MODELS } from "./models.js";
import { defaultEvalScenarios, EVAL_SCENARIOS } from "./scenarios/index.js";
import type {
  EvalCellArtifact,
  EvalGroupStats,
  EvalModelSummaryMeta,
  EvalRunSummary,
  EvalScenarioSummaryMeta,
} from "./types.js";

const FALLBACK_MODEL_COLORS = [
  "#059669",
  "#2563EB",
  "#D97706",
  "#DC2626",
  "#7C3AED",
  "#0284C7",
  "#0D9488",
];

export interface EvalReportOutputs {
  reportPath: string;
  summaryPath: string;
  svgPath: string;
  pngPath: string | undefined;
  summary: EvalRunSummary;
}

export function canonicalTrialKey(record: {
  modelId?: string;
  scenarioId?: string;
  runIndex?: number;
  cellId?: string;
}): string {
  if (record.modelId && record.scenarioId) {
    return `${record.modelId}::${record.scenarioId}#${record.runIndex ?? 1}`;
  }
  return record.cellId ?? "";
}

export async function readEvalResultsJsonl(
  outputDir: string,
  options?: { requireFile?: boolean },
): Promise<EvalCellArtifact[]> {
  const jsonlPath = path.join(outputDir, "results.jsonl");
  if (!existsSync(jsonlPath)) {
    if (options?.requireFile) {
      throw new Error(`Eval results file not found: ${jsonlPath}`);
    }
    return [];
  }
  const raw = await readFile(jsonlPath, "utf8");
  const latestByTrial = new Map<string, EvalCellArtifact>();
  for (const line of raw.split(/\r?\n/u)) {
    if (!line.trim()) continue;
    try {
      const rec = JSON.parse(line) as EvalCellArtifact;
      const key = canonicalTrialKey(rec);
      if (key) latestByTrial.set(key, rec);
    } catch {
      // skip malformed line
    }
  }
  return [...latestByTrial.values()];
}

export async function generateEvalReportAndCharts(
  outputDir: string,
  options?: { requireFile?: boolean },
): Promise<EvalReportOutputs> {
  const resolvedDir = path.resolve(outputDir);
  const records = await readEvalResultsJsonl(resolvedDir, options);
  await mkdir(resolvedDir, { recursive: true });

  const summary = aggregateSummary(records);
  const reportMd = renderMarkdownReport(records, summary);
  const svg = renderScoreChartSvg(summary);

  const reportPath = path.join(resolvedDir, "report.md");
  const summaryPath = path.join(resolvedDir, "summary.json");
  const svgPath = path.join(resolvedDir, "score-chart.svg");
  const pngPath = path.join(resolvedDir, "score-chart.png");

  await writeFile(reportPath, reportMd, "utf8");
  await writeFile(summaryPath, `${JSON.stringify(summary, null, 2)}\n`, "utf8");
  await writeFile(svgPath, svg, "utf8");

  const renderedPngPath = await tryRenderSvgToPng(svg, pngPath);
  return { reportPath, summaryPath, svgPath, pngPath: renderedPngPath, summary };
}

export async function tryRenderSvgToPng(svg: string, pngPath: string): Promise<string | undefined> {
  try {
    const { default: sharp } = await import("sharp");
    await sharp(Buffer.from(svg, "utf8"), { density: 180 }).png().toFile(pngPath);
    return pngPath;
  } catch {
    return undefined;
  }
}

function avg(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

export function resolveModelsForSummary(records: EvalCellArtifact[]): EvalModelSummaryMeta[] {
  if (records.length === 0) {
    return defaultEvalModels().map((m) => ({
      id: m.id,
      label: m.label,
      shortLabel: m.shortLabel,
      effort: m.effort ?? null,
      color: m.color,
    }));
  }
  const seenIds = new Set(records.map((r) => r.modelId).filter(Boolean));
  const ordered: EvalModelSummaryMeta[] = EVAL_MODELS.filter((m) => seenIds.has(m.id)).map((m) => {
    const sample = records.find((r) => r.modelId === m.id);
    return {
      id: m.id,
      label: m.label,
      shortLabel: m.shortLabel,
      effort: sample?.effort ?? m.effort ?? null,
      color: m.color,
    };
  });
  const knownIds = new Set(ordered.map((m) => m.id));
  let extraIdx = 0;
  for (const rec of records) {
    if (!rec.modelId || knownIds.has(rec.modelId)) continue;
    knownIds.add(rec.modelId);
    ordered.push({
      id: rec.modelId,
      label: rec.modelLabel || rec.modelId,
      shortLabel: rec.modelLabel || rec.modelId,
      effort: rec.effort ?? null,
      color: FALLBACK_MODEL_COLORS[extraIdx++ % FALLBACK_MODEL_COLORS.length] ?? "#10B981",
    });
  }
  return ordered;
}

export function resolveScenariosForSummary(records: EvalCellArtifact[]): EvalScenarioSummaryMeta[] {
  if (records.length === 0) {
    return defaultEvalScenarios().map((s) => ({
      id: s.id,
      category: s.category,
    }));
  }
  const seenIds = new Set(records.map((r) => r.scenarioId).filter(Boolean));
  const ordered: EvalScenarioSummaryMeta[] = EVAL_SCENARIOS.filter((s) => seenIds.has(s.id)).map(
    (s) => ({
      id: s.id,
      category: s.category,
    }),
  );
  const knownIds = new Set(ordered.map((s) => s.id));
  for (const rec of records) {
    if (!rec.scenarioId || knownIds.has(rec.scenarioId)) continue;
    knownIds.add(rec.scenarioId);
    ordered.push({
      id: rec.scenarioId,
      category: rec.scenarioCategory || "custom",
    });
  }
  return ordered;
}

export function summarizeGroup(group: EvalCellArtifact[]): EvalGroupStats {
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

export function aggregateSummary(records: EvalCellArtifact[]): EvalRunSummary {
  const models = resolveModelsForSummary(records);
  const scenarios = resolveScenariosForSummary(records);
  const overall = summarizeGroup(records);

  const byModel: EvalRunSummary["byModel"] = {};
  for (const model of models) {
    const group = records.filter((r) => r.modelId === model.id);
    byModel[model.id] = {
      ...model,
      ...summarizeGroup(group),
    };
  }

  const byScenario: EvalRunSummary["byScenario"] = {};
  for (const scenario of scenarios) {
    const group = records.filter((r) => r.scenarioId === scenario.id);
    byScenario[scenario.id] = {
      category: scenario.category,
      ...summarizeGroup(group),
    };
  }

  return {
    totalRuns: records.length,
    totalCostUsd: overall.totalCostUsd,
    models,
    scenarios,
    overall,
    byModel,
    byScenario,
  };
}

export function renderMarkdownReport(records: EvalCellArtifact[], summary: EvalRunSummary): string {
  const o = summary.overall;
  const firstGit = records.find((r) => r.git?.commit)?.git;
  const gitLine = firstGit?.commit
    ? `- **Revision**: \`${firstGit.commit}\`${firstGit.branch ? ` (\`${firstGit.branch}\`)` : ""}${firstGit.dirty ? " [dirty]" : ""}`
    : undefined;

  const lines = [
    `# ${product.name} Evaluation Report`,
    "",
    `- **Total runs**: ${summary.totalRuns} (${summary.models.length} models × ${summary.scenarios.length} scenarios)`,
    `- **Total API spend**: $${summary.totalCostUsd.toFixed(4)}`,
    ...(gitLine ? [gitLine] : []),
    "",
    "## Overall Summary",
    "",
    "| Mean Score (/100) | Pass Rate | Avg Duration (s) | Avg Rounds | Avg Execute | Avg Tools | Failed Tools/Run | Syntax Err | Runtime Err | Edit Mismatch | Total Cost ($) | Avg Cost ($) | Avg Reasoning Chars |",
    "| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    `| ${o.avgScore} | ${o.passRate}% | ${o.avgDurationSec} | ${o.avgRounds} | ${o.avgExecuteCalls} | ${o.avgToolCalls} | ${o.avgFailedTools} | ${o.syntaxErrors} | ${o.runtimeErrors} | ${o.editMismatchErrors} | $${o.totalCostUsd.toFixed(3)} | $${o.avgCostUsd.toFixed(4)} | ${o.avgReasoningChars} |`,
    "",
    "## By Model",
    "",
    "| Model (Effort) | Runs | Mean Score (/100) | Pass Rate | Avg Duration (s) | Avg Rounds | Avg Execute | Avg Tools | Failed Tools | Syntax Err | Runtime Err | Total Cost ($) |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];

  for (const model of summary.models) {
    const m = summary.byModel[model.id];
    if (!m) continue;
    const effortTag = model.effort ? ` (${model.effort})` : "";
    lines.push(
      `| ${model.label}${effortTag} | ${m.count} | ${m.avgScore} | ${m.passRate}% | ${m.avgDurationSec} | ${m.avgRounds} | ${m.avgExecuteCalls} | ${m.avgToolCalls} | ${m.failedToolCalls} | ${m.syntaxErrors} | ${m.runtimeErrors} | $${m.totalCostUsd.toFixed(3)} |`,
    );
  }

  lines.push(
    "",
    "## By Scenario",
    "",
    "| Scenario | Category | Runs | Mean Score (/100) | Pass Rate | Avg Duration (s) | Avg Rounds | Avg Tools | Avg Cost ($) |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  );

  for (const scenario of summary.scenarios) {
    const sc = summary.byScenario[scenario.id];
    if (!sc) continue;
    lines.push(
      `| \`${scenario.id}\` | ${scenario.category} | ${sc.count} | ${sc.avgScore} | ${sc.passRate}% | ${sc.avgDurationSec} | ${sc.avgRounds} | ${sc.avgToolCalls} | $${sc.avgCostUsd.toFixed(4)} |`,
    );
  }

  lines.push(
    "",
    "## Per-Run Breakdown",
    "",
    "| Model | Scenario | Run | Score | Duration (s) | Rounds | Execute | Tools | Failed | Cost ($) | Reasoning Segs | Outcome |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |",
  );

  for (const r of records) {
    const note = r.error
      ? `ERR: ${r.error.slice(0, 80)}`
      : (r.checks ?? [])
          .filter((c) => !c.passed)
          .map((c) => `${c.id}:${c.points}/${c.maxPoints}`)
          .join(", ") || "ALL PASS";
    lines.push(
      `| ${r.modelLabel || r.modelId} | ${r.scenarioId} | ${r.runIndex ?? 1} | ${r.score} | ${((r.metrics?.durationMs ?? 0) / 1000).toFixed(1)} | ${r.metrics?.llmRounds ?? 0} | ${r.metrics?.executeCalls ?? 0} | ${r.metrics?.toolCalls ?? 0} | ${r.metrics?.failedToolCalls ?? 0} | $${(r.metrics?.costUsd ?? 0).toFixed(4)} | ${r.metrics?.reasoningSegmentsCount ?? 0} | ${note.replaceAll("|", "/")} |`,
    );
  }

  return `${lines.join("\n")}\n`;
}

export function renderScoreChartSvg(summary: EvalRunSummary): string {
  const width = 1280;
  const height = 820;
  const o = summary.overall;

  const p1 = { x: 90, y: 124, w: 680, h: 261 };
  const yForScore = (score: number) =>
    p1.y + p1.h - (Math.max(0, Math.min(100, score)) / 100) * p1.h;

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

  const kpiRows = [
    { label: "Mean Score", value: `${o.avgScore.toFixed(1)} / 100`, accent: "#10B981" },
    {
      label: "Pass Rate",
      value: `${o.passRate.toFixed(1)}% (${summary.totalRuns} runs)`,
      accent: "#059669",
    },
    {
      label: "Avg Duration / Rounds",
      value: `${o.avgDurationSec.toFixed(1)}s  |  ${o.avgRounds.toFixed(1)} rounds`,
      accent: "#2563EB",
    },
    {
      label: "Avg Execute / Tools",
      value: `${o.avgExecuteCalls.toFixed(1)} exec  |  ${o.avgToolCalls.toFixed(1)} tools`,
      accent: "#7C3AED",
    },
    {
      label: "Errors (Syn / Run / Edit)",
      value: `${o.syntaxErrors} / ${o.runtimeErrors} / ${o.editMismatchErrors}`,
      accent: "#DC2626",
    },
    {
      label: "Spend (Total / Avg)",
      value: `$${o.totalCostUsd.toFixed(3)}  |  $${o.avgCostUsd.toFixed(4)}/run`,
      accent: "#D97706",
    },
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

  const p2 = { x: 90, y: 494, w: 1140, h: 246 };
  const y2ForScore = (score: number) =>
    p2.y + p2.h - (Math.max(0, Math.min(100, score)) / 100) * p2.h;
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
  const sharedCategory = summary.scenarios.every(
    (sc) => sc.category === summary.scenarios[0]?.category,
  )
    ? summary.scenarios[0]?.category
    : undefined;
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
      <text x="${labelCenter}" y="${p2.y + p2.h + 22}" text-anchor="middle" font-size="${sharedCategory ? 9.5 : 11.5}" font-weight="600" fill="#1E293B">${escapeXml(sharedCategory ? shortId : sc.category)}</text>
      <text x="${labelCenter}" y="${p2.y + p2.h + 38}" text-anchor="middle" font-size="10" fill="#64748B">${sharedCategory ? "" : escapeXml(shortId)}</text>
      <text x="${labelCenter}" y="${p2.y + p2.h + (sharedCategory ? 38 : 52)}" text-anchor="middle" font-size="9.5" fill="#94A3B8">${escapeXml(`${stats?.avgDurationSec ?? 0}s | ${stats?.avgRounds ?? 0}r`)}</text>`;
    })
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <rect width="100%" height="100%" fill="#FFFFFF" />
  <text x="90" y="42" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif" font-size="22" font-weight="700" fill="#0F172A">${escapeXml(`${product.name} Evaluation (${summary.totalRuns} Runs)`)}</text>
  <text x="90" y="66" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif" font-size="13" fill="#475569">Real Harness | OS Sandbox Isolated | ${summary.models.length} Models × ${summary.scenarios.length} Scenarios</text>
  <g font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
    <text x="90" y="92" font-size="14" font-weight="700" fill="#0F172A">Per-Model Mean Score</text>
    ${gridLines}
    ${modelBars}
    ${meanLine}
    ${kpiCards}
    <text x="90" y="462" font-size="15" font-weight="700" fill="#0F172A">Per-Scenario Mean Score Breakdown${sharedCategory ? ` · ${escapeXml(sharedCategory)}` : ""}</text>
    ${grid2}
    ${scenarioBars}
  </g>
</svg>
`;
}

export function escapeXml(value: string): string {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}
