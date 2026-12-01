import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { CODE_MODE_EVAL_MODELS, CODE_MODE_EVAL_MODES } from "./models.mjs";
import { CODE_MODE_EVAL_SCENARIOS } from "./scenarios.mjs";

const MODE_LABELS = {
  "function-calling": "Function Calling",
  hybrid: "Hybrid",
  "code-mode": "Code Mode",
};

const MODE_COLORS = {
  "function-calling": "#64748B",
  hybrid: "#2563EB",
  "code-mode": "#10B981",
};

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
  const svg = renderScoreJumpSvg(summary);

  const reportPath = path.join(outputDir, "report.md");
  const summaryPath = path.join(outputDir, "summary.json");
  const svgPath = path.join(outputDir, "score-jump-chart.svg");
  const pngPath = path.join(outputDir, "score-jump-chart.png");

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

function aggregateSummary(records) {
  const byMode = {};
  for (const mode of CODE_MODE_EVAL_MODES) {
    const group = records.filter((r) => r.mode === mode);
    byMode[mode] = {
      count: group.length,
      avgScore: round2(avg(group.map((r) => r.score))),
      passRate: round2(avg(group.map((r) => (r.passed ? 100 : 0)))),
      avgDurationSec: round2(avg(group.map((r) => (r.metrics?.durationMs ?? 0) / 1000))),
      avgRounds: round2(avg(group.map((r) => r.metrics?.llmRounds ?? 0))),
      avgToolCalls: round2(avg(group.map((r) => r.metrics?.toolCalls ?? 0))),
      avgFailedTools: round2(avg(group.map((r) => r.metrics?.failedToolCalls ?? 0))),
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

  const byModelMode = {};
  for (const model of CODE_MODE_EVAL_MODELS) {
    byModelMode[model.id] = {};
    for (const mode of CODE_MODE_EVAL_MODES) {
      const group = records.filter((r) => r.modelId === model.id && r.mode === mode);
      byModelMode[model.id][mode] = {
        count: group.length,
        avgScore: round2(avg(group.map((r) => r.score))),
        passRate: round2(avg(group.map((r) => (r.passed ? 100 : 0)))),
        avgDurationSec: round2(avg(group.map((r) => (r.metrics?.durationMs ?? 0) / 1000))),
        avgRounds: round2(avg(group.map((r) => r.metrics?.llmRounds ?? 0))),
        avgToolCalls: round2(avg(group.map((r) => r.metrics?.toolCalls ?? 0))),
        totalCostUsd: round4(group.reduce((s, r) => s + (r.metrics?.costUsd ?? 0), 0)),
        syntaxErrors: group.reduce((s, r) => s + (r.metrics?.syntaxErrors ?? 0), 0),
        runtimeErrors: group.reduce((s, r) => s + (r.metrics?.runtimeErrors ?? 0), 0),
      };
    }
  }

  const byScenarioMode = {};
  for (const scenario of CODE_MODE_EVAL_SCENARIOS) {
    byScenarioMode[scenario.id] = {};
    for (const mode of CODE_MODE_EVAL_MODES) {
      const group = records.filter((r) => r.scenarioId === scenario.id && r.mode === mode);
      byScenarioMode[scenario.id][mode] = {
        count: group.length,
        avgScore: round2(avg(group.map((r) => r.score))),
        passRate: round2(avg(group.map((r) => (r.passed ? 100 : 0)))),
        avgDurationSec: round2(avg(group.map((r) => (r.metrics?.durationMs ?? 0) / 1000))),
        avgRounds: round2(avg(group.map((r) => r.metrics?.llmRounds ?? 0))),
        avgCostUsd: round4(avg(group.map((r) => r.metrics?.costUsd ?? 0))),
      };
    }
  }

  return {
    totalRuns: records.length,
    totalCostUsd: round4(records.reduce((s, r) => s + (r.metrics?.costUsd ?? 0), 0)),
    byMode,
    byModelMode,
    byScenarioMode,
  };
}

function renderMarkdownReport(records, summary) {
  const lines = [
    "# Spirit Code Mode 三态生产评测报告",
    "",
    `- **样本总数**：${summary.totalRuns} runs（5 模型 × 3 态 × 6 高难场景）`,
    `- **总计 API 支出**：$${summary.totalCostUsd.toFixed(4)}`,
    "",
    "## 一、三态总览对比",
    "",
    "| 模式 | 平均分 (/100) | 满分通过率 (Pass@1) | 平均耗时 (s) | 平均 LLM 轮次 | 平均工具调用 | 失败工具/次 | JS 语法错 | JS 运行时错 | 编辑失配错 | 总费用 ($) | 单题均费 ($) | 平均推理字数 |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];

  for (const mode of CODE_MODE_EVAL_MODES) {
    const m = summary.byMode[mode];
    lines.push(
      `| **${MODE_LABELS[mode]}** | ${m.avgScore} | ${m.passRate}% | ${m.avgDurationSec} | ${m.avgRounds} | ${m.avgToolCalls} | ${m.avgFailedTools} | ${m.syntaxErrors} | ${m.runtimeErrors} | ${m.editMismatchErrors} | $${m.totalCostUsd.toFixed(3)} | $${m.avgCostUsd.toFixed(4)} | ${m.avgReasoningChars} |`,
    );
  }

  lines.push(
    "",
    "## 二、分模型三态跃升对比",
    "",
    "| 模型 (Effort) | Function Calling | Hybrid | Code Mode | Δ (Hybrid - FC) | Δ (Code Mode - FC) | Δ (Code Mode - Hybrid) | 总费用 ($) |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  );

  for (const model of CODE_MODE_EVAL_MODELS) {
    const fc = summary.byModelMode[model.id]["function-calling"];
    const hy = summary.byModelMode[model.id]["hybrid"];
    const cm = summary.byModelMode[model.id]["code-mode"];
    const dHy = round2(hy.avgScore - fc.avgScore);
    const dCm = round2(cm.avgScore - fc.avgScore);
    const dCmHy = round2(cm.avgScore - hy.avgScore);
    const modelCost = round4(fc.totalCostUsd + hy.totalCostUsd + cm.totalCostUsd);
    lines.push(
      `| ${model.label} (${model.effort}) | ${fc.avgScore} (${fc.passRate}%) | ${hy.avgScore} (${hy.passRate}%) | ${cm.avgScore} (${cm.passRate}%) | ${signed(dHy)} | ${signed(dCm)} | ${signed(dCmHy)} | $${modelCost.toFixed(3)} |`,
    );
  }

  lines.push(
    "",
    "## 三、分场景三态表现矩阵",
    "",
    "| 场景 | FC 分数 / 耗时 / 轮次 | Hybrid 分数 / 耗时 / 轮次 | Code Mode 分数 / 耗时 / 轮次 |",
    "| --- | --- | --- | --- |",
  );

  for (const scenario of CODE_MODE_EVAL_SCENARIOS) {
    const fc = summary.byScenarioMode[scenario.id]["function-calling"];
    const hy = summary.byScenarioMode[scenario.id]["hybrid"];
    const cm = summary.byScenarioMode[scenario.id]["code-mode"];
    lines.push(
      `| \`${scenario.id}\` | ${fc.avgScore} / ${fc.avgDurationSec}s / ${fc.avgRounds}r | ${hy.avgScore} / ${hy.avgDurationSec}s / ${hy.avgRounds}r | ${cm.avgScore} / ${cm.avgDurationSec}s / ${cm.avgRounds}r |`,
    );
  }

  lines.push(
    "",
    "## 四、逐样本得分与错误归因明细",
    "",
    "| 模型 | 模式 | 场景 | 分数 | 耗时 (s) | 轮次 | 工具调用 | 失败数 | 费用 ($) | Reasoning 段数 | 状态/摘要 |",
    "| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |",
  );

  for (const r of records) {
    const note = r.error
      ? `ERR: ${r.error.slice(0, 80)}`
      : r.checks
          .filter((c) => !c.passed)
          .map((c) => `${c.id}:${c.points}/${c.maxPoints}`)
          .join(", ") || "ALL PASS";
    lines.push(
      `| ${r.modelLabel} | ${r.mode} | ${r.scenarioId} | ${r.score} | ${((r.metrics?.durationMs ?? 0) / 1000).toFixed(1)} | ${r.metrics?.llmRounds ?? 0} | ${r.metrics?.toolCalls ?? 0} | ${r.metrics?.failedToolCalls ?? 0} | $${(r.metrics?.costUsd ?? 0).toFixed(4)} | ${r.metrics?.reasoningSegmentsCount ?? 0} | ${note.replaceAll("|", "/")} |`,
    );
  }

  return `${lines.join("\n")}\n`;
}

function renderScoreJumpSvg(summary) {
  const width = 1280;
  const height = 820;

  // Panel 1 (Top): Model Score Jump Trajectory across Function Calling -> Hybrid -> Code Mode
  const p1 = { x: 90, y: 90, w: 680, h: 300 };
  const xCoords = [p1.x + 80, p1.x + p1.w / 2, p1.x + p1.w - 80];
  const yForScore = (score) => p1.y + p1.h - (Math.max(0, Math.min(100, score)) / 100) * p1.h;

  const gridLines = [0, 20, 40, 60, 80, 100]
    .map((tick) => {
      const y = yForScore(tick);
      return `<line x1="${p1.x}" y1="${y}" x2="${p1.x + p1.w}" y2="${y}" stroke="#E2E8F0" stroke-width="1" />
      <text x="${p1.x - 14}" y="${y + 4}" text-anchor="end" font-size="12" fill="#64748B">${tick}</text>`;
    })
    .join("\n");

  const modeXLabels = CODE_MODE_EVAL_MODES.map(
    (mode, idx) =>
      `<text x="${xCoords[idx]}" y="${p1.y + p1.h + 28}" text-anchor="middle" font-size="14" font-weight="600" fill="#1E293B">${MODE_LABELS[mode]}</text>`,
  ).join("\n");

  const modelPaths = CODE_MODE_EVAL_MODELS.map((model, mIdx) => {
    const scores = CODE_MODE_EVAL_MODES.map((mode) => summary.byModelMode[model.id]?.[mode]?.avgScore ?? 0);
    const points = scores.map((s, idx) => `${xCoords[idx]},${yForScore(s)}`).join(" ");
    const dots = scores
      .map(
        (s, idx) =>
          `<circle cx="${xCoords[idx]}" cy="${yForScore(s)}" r="5" fill="${model.color}" stroke="#FFFFFF" stroke-width="2" />
          <text x="${xCoords[idx] + (idx === 2 ? 12 : idx === 0 ? -12 : 0)}" y="${yForScore(s) - 10 + (mIdx % 2 === 0 ? -2 : 18)}" text-anchor="${idx === 2 ? "start" : idx === 0 ? "end" : "middle"}" font-size="11" font-weight="600" fill="${model.color}">${s.toFixed(1)}</text>`,
      )
      .join("\n");
    return `<polyline fill="none" stroke="${model.color}" stroke-width="2.6" stroke-opacity="0.9" points="${points}" />\n${dots}`;
  }).join("\n");

  const meanScores = CODE_MODE_EVAL_MODES.map((mode) => summary.byMode[mode]?.avgScore ?? 0);
  const meanPoints = meanScores.map((s, idx) => `${xCoords[idx]},${yForScore(s)}`).join(" ");
  const meanOverlay = `
    <polyline fill="none" stroke="#0F172A" stroke-width="4" stroke-dasharray="7 5" points="${meanPoints}" />
    ${meanScores
      .map(
        (s, idx) =>
          `<circle cx="${xCoords[idx]}" cy="${yForScore(s)}" r="6.5" fill="#0F172A" stroke="#FFFFFF" stroke-width="2" />`,
      )
      .join("\n")}
  `;

  // Legend (Top Right)
  const legendItems = [
    ...CODE_MODE_EVAL_MODELS.map((m) => ({ label: `${m.shortLabel} (${m.effort})`, color: m.color, dashed: false })),
    { label: "5-Model Mean", color: "#0F172A", dashed: true },
  ]
    .map((item, idx) => {
      const y = 115 + idx * 28;
      return `<line x1="825" y1="${y}" x2="860" y2="${y}" stroke="${item.color}" stroke-width="${item.dashed ? 4 : 3}" ${item.dashed ? 'stroke-dasharray="6 4"' : ""} />
      <text x="872" y="${y + 4}" font-size="13" font-weight="${item.dashed ? "700" : "500"}" fill="#1E293B">${escapeXml(item.label)}</text>`;
    })
    .join("\n");

  // KPI cards (Top Right bottom)
  const kpiCards = CODE_MODE_EVAL_MODES.map((mode, idx) => {
    const m = summary.byMode[mode];
    const y = 295 + idx * 42;
    return `<rect x="820" y="${y}" width="410" height="34" rx="6" fill="#F8FAFC" stroke="#CBD5E1" />
    <text x="834" y="${y + 21}" font-size="12" font-weight="700" fill="${MODE_COLORS[mode]}">${MODE_LABELS[mode]}</text>
    <text x="965" y="${y + 21}" font-size="12" fill="#0F172A">Score ${m.avgScore.toFixed(1)} | ${m.avgDurationSec.toFixed(1)}s | ${m.avgRounds.toFixed(1)}r | $${m.avgCostUsd.toFixed(3)}/run</text>`;
  }).join("\n");

  // Panel 2 (Bottom): 6 Scenarios × 3 Modes Grouped Bar Chart
  const p2 = { x: 90, y: 485, w: 1140, h: 255 };
  const y2ForScore = (score) => p2.y + p2.h - (Math.max(0, Math.min(100, score)) / 100) * p2.h;
  const grid2 = [0, 25, 50, 75, 100]
    .map((tick) => {
      const y = y2ForScore(tick);
      return `<line x1="${p2.x}" y1="${y}" x2="${p2.x + p2.w}" y2="${y}" stroke="#E2E8F0" stroke-width="1" />
      <text x="${p2.x - 14}" y="${y + 4}" text-anchor="end" font-size="11" fill="#64748B">${tick}</text>`;
    })
    .join("\n");

  const slotWidth = p2.w / CODE_MODE_EVAL_SCENARIOS.length;
  const barWidth = 34;
  const bars = CODE_MODE_EVAL_SCENARIOS.map((sc, sIdx) => {
    const groupX = p2.x + sIdx * slotWidth + (slotWidth - barWidth * 3 - 12) / 2;
    const modeBars = CODE_MODE_EVAL_MODES.map((mode, mIdx) => {
      const val = summary.byScenarioMode[sc.id]?.[mode]?.avgScore ?? 0;
      const bx = groupX + mIdx * (barWidth + 6);
      const by = y2ForScore(val);
      const bh = Math.max(1, p2.y + p2.h - by);
      return `<rect x="${bx}" y="${by}" width="${barWidth}" height="${bh}" rx="4" fill="${MODE_COLORS[mode]}" />
      <text x="${bx + barWidth / 2}" y="${by - 6}" text-anchor="middle" font-size="10.5" font-weight="600" fill="#334155">${val.toFixed(0)}</text>`;
    }).join("\n");
    const labelCenter = p2.x + sIdx * slotWidth + slotWidth / 2;
    return `${modeBars}
    <text x="${labelCenter}" y="${p2.y + p2.h + 22}" text-anchor="middle" font-size="11.5" font-weight="600" fill="#1E293B">${escapeXml(sc.category)}</text>
    <text x="${labelCenter}" y="${p2.y + p2.h + 38}" text-anchor="middle" font-size="10" fill="#64748B">${escapeXml(sc.id)}</text>`;
  }).join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <rect width="100%" height="100%" fill="#FFFFFF" />
  <text x="90" y="42" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif" font-size="22" font-weight="700" fill="#0F172A">Spirit Code Mode Evaluation — 3-Mode Score Jump Chart (${summary.totalRuns} Runs)</text>
  <text x="90" y="66" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif" font-size="13" fill="#475569">Real Spirit Harness | macOS sandbox-exec isolated | 5 Frontier Models × 3 Modes × 6 Production Scenarios</text>
  <g font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
    ${gridLines}
    ${modeXLabels}
    ${modelPaths}
    ${meanOverlay}
    ${legendItems}
    ${kpiCards}
    <text x="90" y="462" font-size="15" font-weight="700" fill="#0F172A">Per-Scenario Mean Score Breakdown (Function Calling vs Hybrid vs Code Mode)</text>
    ${grid2}
    ${bars}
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

function signed(n) {
  return n >= 0 ? `+${n.toFixed(2)}` : n.toFixed(2);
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
