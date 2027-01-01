import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { product } from "@spiritagent/product";

import {
  canonicalTrialKey,
  escapeXml,
  readEvalResultsJsonl,
  resolveModelsForSummary,
  resolveScenariosForSummary,
  round2,
  round4,
  summarizeGroup,
  tryRenderSvgToPng,
} from "./report.js";
import type {
  EvalCellArtifact,
  EvalDiffCellEntry,
  EvalDiffDelta,
  EvalDiffSummary,
  EvalGroupStats,
} from "./types.js";

export interface EvalDiffOptions {
  baselineDir: string;
  candidateDir: string;
  outputDir?: string;
  baselineLabel?: string;
  candidateLabel?: string;
}

export interface EvalDiffOutputs {
  reportPath: string;
  summaryPath: string;
  svgPath: string;
  pngPath: string | undefined;
  summary: EvalDiffSummary;
}

export function computeGroupDelta(
  baseline: EvalGroupStats,
  candidate: EvalGroupStats,
): EvalDiffDelta {
  return {
    avgScoreDelta: round2(candidate.avgScore - baseline.avgScore),
    passRateDelta: round2(candidate.passRate - baseline.passRate),
    avgDurationSecDelta: round2(candidate.avgDurationSec - baseline.avgDurationSec),
    avgRoundsDelta: round2(candidate.avgRounds - baseline.avgRounds),
    avgExecuteCallsDelta: round2(candidate.avgExecuteCalls - baseline.avgExecuteCalls),
    avgToolCallsDelta: round2(candidate.avgToolCalls - baseline.avgToolCalls),
    avgFailedToolsDelta: round2(candidate.avgFailedTools - baseline.avgFailedTools),
    failedToolCallsDelta: candidate.failedToolCalls - baseline.failedToolCalls,
    totalCostUsdDelta: round4(candidate.totalCostUsd - baseline.totalCostUsd),
    avgCostUsdDelta: round4(candidate.avgCostUsd - baseline.avgCostUsd),
  };
}

// A retry replaces the previous trial without changing its position in the report.
function latestTrials(records: EvalCellArtifact[]) {
  const trials = new Map<string, EvalCellArtifact>();
  for (const record of records) trials.set(canonicalTrialKey(record), record);
  return trials;
}

type CellTrials = { all: EvalCellArtifact[]; matched: EvalCellArtifact[] };

function indexTrials(trials: Map<string, EvalCellArtifact>, other: Map<string, EvalCellArtifact>) {
  const matched: EvalCellArtifact[] = [];
  const byModel = new Map<string, EvalCellArtifact[]>();
  const byScenario = new Map<string, EvalCellArtifact[]>();
  const cells = new Map<string, Map<string, CellTrials>>();

  function append(groups: Map<string, EvalCellArtifact[]>, id: string, trial: EvalCellArtifact) {
    const group = groups.get(id);
    if (group) group.push(trial);
    else groups.set(id, [trial]);
  }

  // Totals use aligned trials only. A cell with no common trial still displays
  // each side's own scores, including disjoint runs of the same model and scenario.
  for (const [key, trial] of trials) {
    const { modelId, scenarioId } = trial;
    let row = cells.get(scenarioId);
    if (!row) {
      row = new Map();
      cells.set(scenarioId, row);
    }
    let cell = row.get(modelId);
    if (!cell) {
      cell = { all: [], matched: [] };
      row.set(modelId, cell);
    }
    cell.all.push(trial);
    if (!other.has(key)) continue;
    cell.matched.push(trial);
    matched.push(trial);
    append(byModel, modelId, trial);
    append(byScenario, scenarioId, trial);
  }
  return { matched, byModel, byScenario, cells };
}

export function buildEvalDiffSummary(params: {
  baselineRecords: EvalCellArtifact[];
  candidateRecords: EvalCellArtifact[];
  baselineDir: string;
  candidateDir: string;
  baselineLabel?: string;
  candidateLabel?: string;
}): EvalDiffSummary {
  const { baselineRecords, candidateRecords, baselineDir, candidateDir } = params;
  const baselineLabel = params.baselineLabel ?? path.basename(baselineDir);
  const candidateLabel = params.candidateLabel ?? path.basename(candidateDir);

  const uniqueBaseline = latestTrials(baselineRecords);
  const uniqueCandidate = latestTrials(candidateRecords);

  const combined = [...uniqueBaseline.values(), ...uniqueCandidate.values()];
  const models = resolveModelsForSummary(combined);
  const scenarios = resolveScenariosForSummary(combined);

  const baseline = indexTrials(uniqueBaseline, uniqueCandidate);
  const candidate = indexTrials(uniqueCandidate, uniqueBaseline);
  const baselineOverall = baseline.matched.length > 0 ? summarizeGroup(baseline.matched) : null;
  const candidateOverall = candidate.matched.length > 0 ? summarizeGroup(candidate.matched) : null;

  const byModel: EvalDiffSummary["byModel"] = {};
  for (const model of models) {
    const bGroup = baseline.byModel.get(model.id);
    const cGroup = candidate.byModel.get(model.id);
    const bStats = bGroup ? summarizeGroup(bGroup) : null;
    const cStats = cGroup ? summarizeGroup(cGroup) : null;
    byModel[model.id] = {
      meta: model,
      baseline: bStats,
      candidate: cStats,
      delta: bStats && cStats ? computeGroupDelta(bStats, cStats) : null,
    };
  }

  const byScenario: EvalDiffSummary["byScenario"] = {};
  for (const scenario of scenarios) {
    const bGroup = baseline.byScenario.get(scenario.id);
    const cGroup = candidate.byScenario.get(scenario.id);
    const bStats = bGroup ? summarizeGroup(bGroup) : null;
    const cStats = cGroup ? summarizeGroup(cGroup) : null;
    byScenario[scenario.id] = {
      category: scenario.category,
      baseline: bStats,
      candidate: cStats,
      delta: bStats && cStats ? computeGroupDelta(bStats, cStats) : null,
    };
  }

  const cells: EvalDiffCellEntry[] = [];
  let matchedPairs = 0;
  let improvedCount = 0;
  let regressedCount = 0;
  let unchangedCount = 0;

  for (const scenario of scenarios) {
    const bRow = baseline.cells.get(scenario.id);
    const cRow = candidate.cells.get(scenario.id);
    for (const model of models) {
      const bCell = bRow?.get(model.id);
      const cCell = cRow?.get(model.id);
      if (!bCell && !cCell) continue;
      const hasAligned = bCell && cCell && bCell.matched.length > 0 && cCell.matched.length > 0;
      const bStats = bCell ? summarizeGroup(hasAligned ? bCell.matched : bCell.all) : null;
      const cStats = cCell ? summarizeGroup(hasAligned ? cCell.matched : cCell.all) : null;

      let classification: EvalDiffCellEntry["classification"];
      let scoreDelta: number | null = null;
      if (hasAligned && bStats && cStats) {
        matchedPairs += 1;
        scoreDelta = round2(cStats.avgScore - bStats.avgScore);
        if (scoreDelta > 0) {
          classification = "improved";
          improvedCount += 1;
        } else if (scoreDelta < 0) {
          classification = "regressed";
          regressedCount += 1;
        } else {
          classification = "unchanged";
          unchangedCount += 1;
        }
      } else if (bStats && cStats) {
        classification = "unaligned";
      } else if (bStats) {
        classification = "baseline-only";
      } else {
        classification = "candidate-only";
      }

      cells.push({
        key: `${model.id}::${scenario.id}`,
        modelId: model.id,
        modelLabel: model.label,
        scenarioId: scenario.id,
        baselineScore: bStats ? bStats.avgScore : null,
        candidateScore: cStats ? cStats.avgScore : null,
        scoreDelta,
        baselinePassRate: bStats ? bStats.passRate : null,
        candidatePassRate: cStats ? cStats.passRate : null,
        baselineDurationSec: bStats ? bStats.avgDurationSec : null,
        candidateDurationSec: cStats ? cStats.avgDurationSec : null,
        baselineRounds: bStats ? bStats.avgRounds : null,
        candidateRounds: cStats ? cStats.avgRounds : null,
        baselineCostUsd: bStats ? bStats.avgCostUsd : null,
        candidateCostUsd: cStats ? cStats.avgCostUsd : null,
        classification,
      });
    }
  }

  return {
    baselineLabel,
    candidateLabel,
    baselineDir,
    candidateDir,
    baselineRuns: uniqueBaseline.size,
    candidateRuns: uniqueCandidate.size,
    matchedPairs,
    improvedCount,
    regressedCount,
    unchangedCount,
    overall: {
      baseline: baselineOverall,
      candidate: candidateOverall,
      delta:
        baselineOverall && candidateOverall
          ? computeGroupDelta(baselineOverall, candidateOverall)
          : null,
    },
    models,
    scenarios,
    byModel,
    byScenario,
    cells,
  };
}

export function renderDiffMarkdownReport(summary: EvalDiffSummary): string {
  const b = summary.overall.baseline;
  const c = summary.overall.candidate;
  const d = summary.overall.delta;

  const lines = [
    `# ${product.name} Evaluation Diff: ${summary.baselineLabel} vs ${summary.candidateLabel}`,
    "",
    `- **Baseline**: \`${summary.baselineDir}\` (${summary.baselineRuns} runs)`,
    `- **Candidate**: \`${summary.candidateDir}\` (${summary.candidateRuns} runs)`,
    `- **Matched (model, scenario) pairs**: ${summary.matchedPairs} (Improved: ${summary.improvedCount}, Regressed: ${summary.regressedCount}, Unchanged: ${summary.unchangedCount})`,
    "",
    "## Overall Comparison (Matched Pairs)",
    "",
    "| Metric | Baseline | Candidate | Delta (Candidate - Baseline) |",
    "| --- | ---: | ---: | ---: |",
    `| Mean Score (/100) | ${b ? b.avgScore : "—"} | ${c ? c.avgScore : "—"} | ${d ? fmtSigned(d.avgScoreDelta) : "—"} |`,
    `| Pass Rate | ${b ? `${b.passRate}%` : "—"} | ${c ? `${c.passRate}%` : "—"} | ${d ? `${fmtSigned(d.passRateDelta)}%` : "—"} |`,
    `| Avg Duration (s) | ${b ? b.avgDurationSec : "—"} | ${c ? c.avgDurationSec : "—"} | ${d ? `${fmtSigned(d.avgDurationSecDelta)}s` : "—"} |`,
    `| Avg Rounds | ${b ? b.avgRounds : "—"} | ${c ? c.avgRounds : "—"} | ${d ? fmtSigned(d.avgRoundsDelta) : "—"} |`,
    `| Avg Execute Calls | ${b ? b.avgExecuteCalls : "—"} | ${c ? c.avgExecuteCalls : "—"} | ${d ? fmtSigned(d.avgExecuteCallsDelta) : "—"} |`,
    `| Avg Tool Calls | ${b ? b.avgToolCalls : "—"} | ${c ? c.avgToolCalls : "—"} | ${d ? fmtSigned(d.avgToolCallsDelta) : "—"} |`,
    `| Avg Failed Tools/Run | ${b ? b.avgFailedTools : "—"} | ${c ? c.avgFailedTools : "—"} | ${d ? fmtSigned(d.avgFailedToolsDelta) : "—"} |`,
    `| Failed Tool Calls | ${b ? b.failedToolCalls : "—"} | ${c ? c.failedToolCalls : "—"} | ${d ? fmtSignedInt(d.failedToolCallsDelta) : "—"} |`,
    `| Avg Cost ($) | ${b ? `$${b.avgCostUsd.toFixed(4)}` : "—"} | ${c ? `$${c.avgCostUsd.toFixed(4)}` : "—"} | ${d ? fmtSignedUsd(d.avgCostUsdDelta, 4) : "—"} |`,
    `| Total Cost ($) | ${b ? `$${b.totalCostUsd.toFixed(3)}` : "—"} | ${c ? `$${c.totalCostUsd.toFixed(3)}` : "—"} | ${d ? fmtSignedUsd(d.totalCostUsdDelta, 3) : "—"} |`,
  ];

  const regressions = summary.cells.filter((cell) => cell.classification === "regressed");
  const improvements = summary.cells.filter((cell) => cell.classification === "improved");

  if (regressions.length > 0) {
    lines.push("", "## Regressions", "");
    for (const cell of regressions) {
      lines.push(
        `- **${cell.modelLabel}** / \`${cell.scenarioId}\`: ${cell.baselineScore} -> ${cell.candidateScore} (${fmtSigned(cell.scoreDelta ?? 0)})`,
      );
    }
  }

  if (improvements.length > 0) {
    lines.push("", "## Improvements", "");
    for (const cell of improvements) {
      lines.push(
        `- **${cell.modelLabel}** / \`${cell.scenarioId}\`: ${cell.baselineScore} -> ${cell.candidateScore} (${fmtSigned(cell.scoreDelta ?? 0)})`,
      );
    }
  }

  lines.push(
    "",
    "## By Model",
    "",
    "| Model | Baseline Score | Candidate Score | Δ Score | Δ Pass Rate | Δ Duration (s) | Δ Rounds | Δ Avg Cost ($) |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  );

  for (const model of summary.models) {
    const entry = summary.byModel[model.id];
    if (!entry) continue;
    const bText = entry.baseline ? `${entry.baseline.avgScore} (${entry.baseline.passRate}%)` : "—";
    const cText = entry.candidate
      ? `${entry.candidate.avgScore} (${entry.candidate.passRate}%)`
      : "—";
    const dScore = entry.delta ? fmtSigned(entry.delta.avgScoreDelta) : "—";
    const dPass = entry.delta ? `${fmtSigned(entry.delta.passRateDelta)}%` : "—";
    const dDur = entry.delta ? fmtSigned(entry.delta.avgDurationSecDelta) : "—";
    const dRnd = entry.delta ? fmtSigned(entry.delta.avgRoundsDelta) : "—";
    const dCost = entry.delta ? fmtSignedUsd(entry.delta.avgCostUsdDelta, 4) : "—";
    lines.push(
      `| ${model.label} | ${bText} | ${cText} | ${dScore} | ${dPass} | ${dDur} | ${dRnd} | ${dCost} |`,
    );
  }

  lines.push(
    "",
    "## By Scenario",
    "",
    "| Scenario | Baseline Score | Candidate Score | Δ Score | Δ Pass Rate | Δ Duration (s) | Δ Rounds | Δ Avg Cost ($) |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  );

  for (const sc of summary.scenarios) {
    const entry = summary.byScenario[sc.id];
    if (!entry) continue;
    const bText = entry.baseline ? `${entry.baseline.avgScore} (${entry.baseline.passRate}%)` : "—";
    const cText = entry.candidate
      ? `${entry.candidate.avgScore} (${entry.candidate.passRate}%)`
      : "—";
    const dScore = entry.delta ? fmtSigned(entry.delta.avgScoreDelta) : "—";
    const dPass = entry.delta ? `${fmtSigned(entry.delta.passRateDelta)}%` : "—";
    const dDur = entry.delta ? fmtSigned(entry.delta.avgDurationSecDelta) : "—";
    const dRnd = entry.delta ? fmtSigned(entry.delta.avgRoundsDelta) : "—";
    const dCost = entry.delta ? fmtSignedUsd(entry.delta.avgCostUsdDelta, 4) : "—";
    lines.push(
      `| \`${sc.id}\` | ${bText} | ${cText} | ${dScore} | ${dPass} | ${dDur} | ${dRnd} | ${dCost} |`,
    );
  }

  lines.push(
    "",
    "## Per-Cell Comparison",
    "",
    "| Model | Scenario | Baseline | Candidate | Δ Score | Status | Duration (s) | Rounds | Avg Cost ($) |",
    "| --- | --- | ---: | ---: | ---: | --- | --- | --- | --- |",
  );

  for (const cell of summary.cells) {
    const bScore = cell.baselineScore !== null ? String(cell.baselineScore) : "—";
    const cScore = cell.candidateScore !== null ? String(cell.candidateScore) : "—";
    const sDelta = cell.scoreDelta !== null ? fmtSigned(cell.scoreDelta) : "—";
    const durStr = `${cell.baselineDurationSec ?? "—"} -> ${cell.candidateDurationSec ?? "—"}`;
    const rndStr = `${cell.baselineRounds ?? "—"} -> ${cell.candidateRounds ?? "—"}`;
    const costStr = `${cell.baselineCostUsd !== null ? `$${cell.baselineCostUsd.toFixed(4)}` : "—"} -> ${cell.candidateCostUsd !== null ? `$${cell.candidateCostUsd.toFixed(4)}` : "—"}`;
    lines.push(
      `| ${cell.modelLabel} | \`${cell.scenarioId}\` | ${bScore} | ${cScore} | ${sDelta} | ${cell.classification} | ${durStr} | ${rndStr} | ${costStr} |`,
    );
  }

  return `${lines.join("\n")}\n`;
}

export function renderDiffChartSvg(summary: EvalDiffSummary): string {
  const width = 1280;
  const height = 820;
  const b = summary.overall.baseline;
  const c = summary.overall.candidate;
  const d = summary.overall.delta;

  const baselineColor = "#94A3B8";
  const candidateColor = "#2563EB";

  const p1 = { x: 90, y: 115, w: 680, h: 270 };
  const y1 = (score: number) => p1.y + p1.h - (Math.max(0, Math.min(100, score)) / 100) * p1.h;

  const grid1 = [0, 20, 40, 60, 80, 100]
    .map((tick) => {
      const y = y1(tick);
      return `<line x1="${p1.x}" y1="${y}" x2="${p1.x + p1.w}" y2="${y}" stroke="#E2E8F0" stroke-width="1" />
      <text x="${p1.x - 14}" y="${y + 4}" text-anchor="end" font-size="12" fill="#64748B">${tick}</text>`;
    })
    .join("\n");

  const modelCount = Math.max(1, summary.models.length);
  const modelSlot = p1.w / modelCount;
  const barW = Math.min(34, Math.max(14, Math.floor(modelSlot * 0.28)));
  const gap = 6;
  const modelBars = summary.models
    .map((model, idx) => {
      const entry = summary.byModel[model.id];
      const bv = entry?.baseline?.avgScore ?? null;
      const cv = entry?.candidate?.avgScore ?? null;
      const delta = entry?.delta?.avgScoreDelta ?? null;
      const center = p1.x + idx * modelSlot + modelSlot / 2;
      const bx = center - barW - gap / 2;
      const cx = center + gap / 2;
      const bSvg =
        bv !== null
          ? `<rect x="${bx}" y="${y1(bv)}" width="${barW}" height="${Math.max(1, p1.y + p1.h - y1(bv))}" rx="4" fill="${baselineColor}" />
      <text x="${bx + barW / 2}" y="${y1(bv) - 6}" text-anchor="middle" font-size="10.5" fill="#475569">${bv.toFixed(1)}</text>`
          : "";
      const cSvg =
        cv !== null
          ? `<rect x="${cx}" y="${y1(cv)}" width="${barW}" height="${Math.max(1, p1.y + p1.h - y1(cv))}" rx="4" fill="${candidateColor}" />
      <text x="${cx + barW / 2}" y="${y1(cv) - 6}" text-anchor="middle" font-size="10.5" font-weight="700" fill="${candidateColor}">${cv.toFixed(1)}</text>`
          : "";
      const deltaColor =
        delta === null ? "#94A3B8" : delta > 0 ? "#059669" : delta < 0 ? "#DC2626" : "#64748B";
      const deltaLabel = delta === null ? "N/A" : `Δ ${fmtSigned(delta)}`;
      return `${bSvg}
      ${cSvg}
      <text x="${center}" y="${p1.y + p1.h + 20}" text-anchor="middle" font-size="11.5" font-weight="600" fill="#1E293B">${escapeXml(model.shortLabel)}</text>
      <text x="${center}" y="${p1.y + p1.h + 36}" text-anchor="middle" font-size="10.5" font-weight="700" fill="${deltaColor}">${escapeXml(deltaLabel)}</text>`;
    })
    .join("\n");

  const kpiRows = [
    {
      label: "Mean Score",
      value:
        b && c && d
          ? `${b.avgScore.toFixed(1)} -> ${c.avgScore.toFixed(1)} (${fmtSigned(d.avgScoreDelta)})`
          : "N/A (no matched pairs)",
      accent: d ? (d.avgScoreDelta >= 0 ? "#10B981" : "#DC2626") : "#94A3B8",
    },
    {
      label: "Pass Rate",
      value:
        b && c && d
          ? `${b.passRate.toFixed(1)}% -> ${c.passRate.toFixed(1)}% (${fmtSigned(d.passRateDelta)}%)`
          : "N/A",
      accent: d ? (d.passRateDelta >= 0 ? "#059669" : "#DC2626") : "#94A3B8",
    },
    {
      label: "Matched Pairs",
      value: `+${summary.improvedCount} imp | -${summary.regressedCount} reg | ${summary.unchangedCount} same`,
      accent: summary.regressedCount > 0 ? "#DC2626" : "#2563EB",
    },
    {
      label: "Avg Duration",
      value:
        b && c && d
          ? `${b.avgDurationSec.toFixed(1)}s -> ${c.avgDurationSec.toFixed(1)}s (${fmtSigned(d.avgDurationSecDelta)}s)`
          : "N/A",
      accent: "#2563EB",
    },
    {
      label: "Avg Rounds / Tools",
      value: d
        ? `${fmtSigned(d.avgRoundsDelta)}r  |  ${fmtSigned(d.avgToolCallsDelta)} tools`
        : "N/A",
      accent: "#7C3AED",
    },
    {
      label: "Avg Cost / Run",
      value:
        b && c && d
          ? `$${b.avgCostUsd.toFixed(4)} -> $${c.avgCostUsd.toFixed(4)} (${fmtSignedUsd(d.avgCostUsdDelta, 4)})`
          : "N/A",
      accent: "#D97706",
    },
  ];
  const kpiCards = kpiRows
    .map((row, idx) => {
      const y = 115 + idx * 45;
      return `<rect x="835" y="${y}" width="400" height="37" rx="6" fill="#F8FAFC" stroke="#CBD5E1" />
      <rect x="835" y="${y}" width="5" height="37" rx="2" fill="${row.accent}" />
      <text x="852" y="${y + 23}" font-size="11.5" font-weight="700" fill="#334155">${escapeXml(row.label)}</text>
      <text x="1222" y="${y + 23}" text-anchor="end" font-size="11.5" font-weight="600" fill="#0F172A">${escapeXml(row.value)}</text>`;
    })
    .join("\n");

  const p2 = { x: 90, y: 495, w: 1140, h: 245 };
  const y2 = (score: number) => p2.y + p2.h - (Math.max(0, Math.min(100, score)) / 100) * p2.h;
  const grid2 = [0, 25, 50, 75, 100]
    .map((tick) => {
      const y = y2(tick);
      return `<line x1="${p2.x}" y1="${y}" x2="${p2.x + p2.w}" y2="${y}" stroke="#E2E8F0" stroke-width="1" />
      <text x="${p2.x - 14}" y="${y + 4}" text-anchor="end" font-size="11" fill="#64748B">${tick}</text>`;
    })
    .join("\n");

  const scCount = Math.max(1, summary.scenarios.length);
  const scSlot = p2.w / scCount;
  const scBarW = Math.min(34, Math.max(12, Math.floor(scSlot * 0.25)));
  const scenarioBars = summary.scenarios
    .map((sc, idx) => {
      const entry = summary.byScenario[sc.id];
      const bv = entry?.baseline?.avgScore ?? null;
      const cv = entry?.candidate?.avgScore ?? null;
      const delta = entry?.delta?.avgScoreDelta ?? null;
      const center = p2.x + idx * scSlot + scSlot / 2;
      const bx = center - scBarW - gap / 2;
      const cx = center + gap / 2;
      const bSvg =
        bv !== null
          ? `<rect x="${bx}" y="${y2(bv)}" width="${scBarW}" height="${Math.max(1, p2.y + p2.h - y2(bv))}" rx="4" fill="${baselineColor}" />
      <text x="${bx + scBarW / 2}" y="${y2(bv) - 6}" text-anchor="middle" font-size="10" fill="#475569">${bv.toFixed(0)}</text>`
          : "";
      const cSvg =
        cv !== null
          ? `<rect x="${cx}" y="${y2(cv)}" width="${scBarW}" height="${Math.max(1, p2.y + p2.h - y2(cv))}" rx="4" fill="${candidateColor}" />
      <text x="${cx + scBarW / 2}" y="${y2(cv) - 6}" text-anchor="middle" font-size="10" font-weight="700" fill="${candidateColor}">${cv.toFixed(0)}</text>`
          : "";
      const shortId = sc.id.length > 24 ? `${sc.id.slice(0, 23)}…` : sc.id;
      const deltaColor =
        delta === null ? "#94A3B8" : delta > 0 ? "#059669" : delta < 0 ? "#DC2626" : "#64748B";
      const deltaLabel = delta === null ? "N/A" : `Δ ${fmtSigned(delta)}`;
      return `${bSvg}
      ${cSvg}
      <text x="${center}" y="${p2.y + p2.h + 20}" text-anchor="middle" font-size="11" font-weight="600" fill="#1E293B">${escapeXml(sc.category)}</text>
      <text x="${center}" y="${p2.y + p2.h + 36}" text-anchor="middle" font-size="9.5" fill="#64748B">${escapeXml(shortId)}</text>
      <text x="${center}" y="${p2.y + p2.h + 50}" text-anchor="middle" font-size="10" font-weight="700" fill="${deltaColor}">${escapeXml(deltaLabel)}</text>`;
    })
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <rect width="100%" height="100%" fill="#FFFFFF" />
  <text x="90" y="40" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif" font-size="21" font-weight="700" fill="#0F172A">${escapeXml(`${product.name} Eval Diff: ${summary.baselineLabel} vs ${summary.candidateLabel}`)}</text>
  <rect x="90" y="54" width="12" height="12" rx="3" fill="${baselineColor}" />
  <text x="108" y="64" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif" font-size="12" fill="#475569">${escapeXml(`Baseline: ${summary.baselineLabel} (${summary.baselineRuns} runs)`)}</text>
  <rect x="390" y="54" width="12" height="12" rx="3" fill="${candidateColor}" />
  <text x="408" y="64" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif" font-size="12" fill="#0F172A" font-weight="600">${escapeXml(`Candidate: ${summary.candidateLabel} (${summary.candidateRuns} runs)`)}</text>
  <g font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
    <text x="90" y="100" font-size="14" font-weight="700" fill="#0F172A">Per-Model Score Comparison</text>
    ${grid1}
    ${modelBars}
    ${kpiCards}
    <text x="90" y="472" font-size="14.5" font-weight="700" fill="#0F172A">Per-Scenario Score Comparison</text>
    ${grid2}
    ${scenarioBars}
  </g>
</svg>
`;
}

export async function generateEvalDiff(options: EvalDiffOptions): Promise<EvalDiffOutputs> {
  const baselineDir = path.resolve(options.baselineDir);
  const candidateDir = path.resolve(options.candidateDir);
  const outputDir = path.resolve(options.outputDir ?? candidateDir);

  const [baselineRecords, candidateRecords] = await Promise.all([
    readEvalResultsJsonl(baselineDir, { requireFile: true }),
    readEvalResultsJsonl(candidateDir, { requireFile: true }),
  ]);

  if (baselineRecords.length === 0) {
    throw new Error(`Baseline results.jsonl contains no valid eval records: ${baselineDir}`);
  }
  if (candidateRecords.length === 0) {
    throw new Error(`Candidate results.jsonl contains no valid eval records: ${candidateDir}`);
  }

  const summary = buildEvalDiffSummary({
    baselineRecords,
    candidateRecords,
    baselineDir,
    candidateDir,
    ...(options.baselineLabel !== undefined ? { baselineLabel: options.baselineLabel } : {}),
    ...(options.candidateLabel !== undefined ? { candidateLabel: options.candidateLabel } : {}),
  });

  await mkdir(outputDir, { recursive: true });
  const reportPath = path.join(outputDir, "diff-report.md");
  const summaryPath = path.join(outputDir, "diff-summary.json");
  const svgPath = path.join(outputDir, "diff-chart.svg");
  const pngPath = path.join(outputDir, "diff-chart.png");

  const reportMd = renderDiffMarkdownReport(summary);
  const svg = renderDiffChartSvg(summary);

  await writeFile(reportPath, reportMd, "utf8");
  await writeFile(summaryPath, `${JSON.stringify(summary, null, 2)}\n`, "utf8");
  await writeFile(svgPath, svg, "utf8");

  const renderedPngPath = await tryRenderSvgToPng(svg, pngPath);
  return { reportPath, summaryPath, svgPath, pngPath: renderedPngPath, summary };
}

function fmtSigned(value: number): string {
  const rounded = round2(value);
  return `${rounded > 0 ? "+" : ""}${rounded.toFixed(2)}`;
}

function fmtSignedInt(value: number): string {
  return `${value > 0 ? "+" : ""}${value}`;
}

function fmtSignedUsd(value: number, digits: number): string {
  const sign = value > 0 ? "+" : value < 0 ? "-" : "";
  return `${sign}$${Math.abs(value).toFixed(digits)}`;
}
