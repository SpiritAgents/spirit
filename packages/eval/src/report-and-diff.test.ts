import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  buildEvalDiffSummary,
  generateEvalDiff,
  renderDiffChartSvg,
  renderDiffMarkdownReport,
} from "./diff.js";
import {
  aggregateSummary,
  generateEvalReportAndCharts,
  readEvalResultsJsonl,
  renderMarkdownReport,
  renderScoreChartSvg,
} from "./report.js";
import type { EvalCellArtifact } from "./types.js";

function makeArtifact(overrides: Partial<EvalCellArtifact>): EvalCellArtifact {
  return {
    cellId: "model-a::scenario-1",
    runIndex: 1,
    modelId: "provider/model-a",
    modelName: "model-a",
    modelLabel: "Model A",
    providerId: "test-provider",
    providerToolsEnabled: false,
    effort: "high",
    scenarioId: "scenario-1",
    scenarioCategory: "testing",
    status: "completed",
    score: 100,
    maxScore: 100,
    passed: true,
    checks: [{ id: "check-1", passed: true, points: 100, maxPoints: 100, detail: "ok" }],
    metrics: {
      durationMs: 10_000,
      ttftMs: 500,
      llmRounds: 4,
      executeCalls: 3,
      innerToolCalls: 6,
      toolCalls: 6,
      failedToolCalls: 0,
      failedExecuteCalls: 0,
      failedInnerToolCalls: 0,
      syntaxErrors: 0,
      runtimeErrors: 0,
      editMismatchErrors: 0,
      discoveryCalls: 0,
      concurrentCodeCalls: 1,
      inputTokens: 10_000,
      cachedInputTokens: 2_000,
      outputTokens: 1_000,
      reasoningTokens: 300,
      reasoningSegmentsCount: 2,
      reasoningChars: 600,
      costUsd: 0.1,
    },
    roundUsages: [],
    timeline: [],
    reasoningSegments: [],
    assistantText: "Done.",
    ...overrides,
  };
}

describe("report and before/after diff", () => {
  it("aggregates single-run summary and renders markdown + SVG", () => {
    const records = [
      makeArtifact({ cellId: "provider/model-a::scenario-1", score: 100, passed: true }),
      makeArtifact({
        cellId: "provider/model-a::scenario-2",
        scenarioId: "scenario-2",
        score: 70,
        passed: false,
        checks: [{ id: "c2", passed: false, points: 70, maxPoints: 100, detail: "partial" }],
      }),
    ];

    const summary = aggregateSummary(records);
    expect(summary.totalRuns).toBe(2);
    expect(summary.overall.avgScore).toBe(85);
    expect(summary.overall.passRate).toBe(50);

    const md = renderMarkdownReport(records, summary);
    expect(md).toContain("Evaluation Report");
    expect(md).toContain("c2:70/100");

    const svg = renderScoreChartSvg(summary);
    expect(svg).toContain("<svg");
    expect(svg).toContain("Per-Model Mean Score");
  });

  it("computes before/after deltas, detects regressions and improvements, and writes diff artifacts", async () => {
    const baselineRecords = [
      makeArtifact({
        cellId: "provider/model-a::scenario-1",
        score: 80,
        passed: false,
      }),
      makeArtifact({
        cellId: "provider/model-a::scenario-2",
        scenarioId: "scenario-2",
        score: 100,
        passed: true,
      }),
    ];
    const candidateRecords = [
      makeArtifact({
        cellId: "provider/model-a::scenario-1",
        score: 100,
        passed: true,
        metrics: { ...makeArtifact({}).metrics, durationMs: 8_000, costUsd: 0.08 },
      }),
      makeArtifact({
        cellId: "provider/model-a::scenario-2",
        scenarioId: "scenario-2",
        score: 60,
        passed: false,
        metrics: { ...makeArtifact({}).metrics, durationMs: 12_000, costUsd: 0.12 },
      }),
    ];

    const diff = buildEvalDiffSummary({
      baselineRecords,
      candidateRecords,
      baselineDir: "/tmp/before",
      candidateDir: "/tmp/after",
      baselineLabel: "Before",
      candidateLabel: "After",
    });

    expect(diff.matchedPairs).toBe(2);
    expect(diff.improvedCount).toBe(1);
    expect(diff.regressedCount).toBe(1);
    expect(diff.unchangedCount).toBe(0);
    expect(diff.overall.delta?.avgScoreDelta).toBe(-10);

    const md = renderDiffMarkdownReport(diff);
    expect(md).toContain("## Regressions");
    expect(md).toContain("## Improvements");
    expect(md).toContain("scenario-2");

    const svg = renderDiffChartSvg(diff);
    expect(svg).toContain("Before vs After");

    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "spirit-eval-diff-test-"));
    try {
      const bDir = path.join(tempRoot, "before");
      const cDir = path.join(tempRoot, "after");
      const outDir = path.join(tempRoot, "out");
      const { mkdir } = await import("node:fs/promises");
      await Promise.all([mkdir(bDir, { recursive: true }), mkdir(cDir, { recursive: true })]);
      await Promise.all([
        writeFile(
          path.join(bDir, "results.jsonl"),
          `${baselineRecords.map((r) => JSON.stringify(r)).join("\n")}\n`,
          "utf8",
        ),
        writeFile(
          path.join(cDir, "results.jsonl"),
          `${candidateRecords.map((r) => JSON.stringify(r)).join("\n")}\n`,
          "utf8",
        ),
      ]);

      const outputs = await generateEvalDiff({
        baselineDir: bDir,
        candidateDir: cDir,
        outputDir: outDir,
        baselineLabel: "main",
        candidateLabel: "feature",
      });
      expect(existsSync(outputs.reportPath)).toBe(true);
      expect(existsSync(outputs.summaryPath)).toBe(true);
      expect(existsSync(outputs.svgPath)).toBe(true);
      const writtenMd = await readFile(outputs.reportPath, "utf8");
      expect(writtenMd).toContain("main vs feature");

      const missingDir = path.join(tempRoot, "does-not-exist");
      await expect(
        generateEvalDiff({ baselineDir: missingDir, candidateDir: cDir }),
      ).rejects.toThrow(/Eval results file not found/);
      await expect(generateEvalReportAndCharts(missingDir, { requireFile: true })).rejects.toThrow(
        /Eval results file not found/,
      );
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("excludes unmatched cells from overall, byModel, and byScenario deltas", () => {
    const matchedBaseline = makeArtifact({
      cellId: "provider/model-a::scenario-1",
      score: 80,
      passed: false,
    });
    const matchedCandidate = makeArtifact({
      cellId: "provider/model-a::scenario-1",
      score: 80,
      passed: false,
    });
    const baselineOnly = makeArtifact({
      cellId: "provider/model-old::scenario-old",
      modelId: "provider/model-old",
      modelLabel: "Model Old",
      scenarioId: "scenario-old",
      score: 20,
      passed: false,
    });
    const candidateOnly = makeArtifact({
      cellId: "provider/model-a::scenario-new",
      modelId: "provider/model-a",
      modelLabel: "Model A",
      scenarioId: "scenario-new",
      score: 100,
      passed: true,
    });

    const diff = buildEvalDiffSummary({
      baselineRecords: [matchedBaseline, baselineOnly],
      candidateRecords: [matchedCandidate, candidateOnly],
      baselineDir: "/tmp/before",
      candidateDir: "/tmp/after",
    });

    expect(diff.matchedPairs).toBe(1);
    expect(diff.overall.baseline?.avgScore).toBe(80);
    expect(diff.overall.candidate?.avgScore).toBe(80);
    expect(diff.overall.delta?.avgScoreDelta).toBe(0);

    // Model A's headline stats only aggregate matched pairs (scenario-1), not unmatched scenario-new.
    expect(diff.byModel["provider/model-a"]?.baseline?.avgScore).toBe(80);
    expect(diff.byModel["provider/model-a"]?.candidate?.avgScore).toBe(80);
    expect(diff.byModel["provider/model-a"]?.delta?.avgScoreDelta).toBe(0);

    // Unmatched model and scenarios stay null rather than 0.
    expect(diff.byModel["provider/model-old"]?.baseline).toBeNull();
    expect(diff.byModel["provider/model-old"]?.candidate).toBeNull();
    expect(diff.byModel["provider/model-old"]?.delta).toBeNull();
    expect(diff.byScenario["scenario-old"]?.delta).toBeNull();
    expect(diff.byScenario["scenario-new"]?.delta).toBeNull();

    const md = renderDiffMarkdownReport(diff);
    expect(md).toContain("| Model Old | — | — | — |");
    expect(md).toContain("baseline-only");
    expect(md).toContain("candidate-only");

    const svg = renderDiffChartSvg(diff);
    expect(svg).toContain(">N/A<");
  });

  it("aligns multi-run diffs by (model, scenario, runIndex) so extra trials do not skew totals or means", () => {
    const baseRun1 = makeArtifact({
      cellId: "provider/model-a::scenario-1#1",
      runIndex: 1,
      score: 80,
      passed: false,
      metrics: { ...makeArtifact({}).metrics, failedToolCalls: 1, costUsd: 0.1 },
    });
    const candRun1 = makeArtifact({
      cellId: "provider/model-a::scenario-1#1",
      runIndex: 1,
      score: 80,
      passed: false,
      metrics: { ...makeArtifact({}).metrics, failedToolCalls: 1, costUsd: 0.1 },
    });
    const candRun2 = makeArtifact({
      cellId: "provider/model-a::scenario-1#2",
      runIndex: 2,
      score: 100,
      passed: true,
      metrics: { ...makeArtifact({}).metrics, failedToolCalls: 5, costUsd: 0.5 },
    });

    const diff = buildEvalDiffSummary({
      baselineRecords: [baseRun1],
      candidateRecords: [candRun1, candRun2],
      baselineDir: "/tmp/before",
      candidateDir: "/tmp/after",
    });

    // Only aligned trial #1 is included in deltas; extra trial #2 does not skew score, failures, or cost.
    expect(diff.matchedPairs).toBe(1);
    expect(diff.overall.baseline?.count).toBe(1);
    expect(diff.overall.candidate?.count).toBe(1);
    expect(diff.overall.delta?.avgScoreDelta).toBe(0);
    expect(diff.overall.delta?.failedToolCallsDelta).toBe(0);
    expect(diff.overall.delta?.avgFailedToolsDelta).toBe(0);
    expect(diff.overall.delta?.totalCostUsdDelta).toBe(0);
  });

  it("deduplicates duplicate trial #1 records and classifies disjoint runIndex pairs as unaligned", () => {
    const legacyTrial1 = makeArtifact({
      cellId: "provider/model-a::scenario-1",
      runIndex: 1,
      score: 40,
      passed: false,
    });
    const newerTrial1 = makeArtifact({
      cellId: "provider/model-a::scenario-1#1",
      runIndex: 1,
      score: 100,
      passed: true,
    });
    const candTrial1 = makeArtifact({
      cellId: "provider/model-a::scenario-1#1",
      runIndex: 1,
      score: 100,
      passed: true,
    });
    const baseDisjoint = makeArtifact({
      cellId: "provider/model-b::scenario-2#1",
      modelId: "provider/model-b",
      modelLabel: "Model B",
      scenarioId: "scenario-2",
      runIndex: 1,
      score: 80,
      passed: false,
    });
    const candDisjoint = makeArtifact({
      cellId: "provider/model-b::scenario-2#2",
      modelId: "provider/model-b",
      modelLabel: "Model B",
      scenarioId: "scenario-2",
      runIndex: 2,
      score: 90,
      passed: false,
    });

    const diff = buildEvalDiffSummary({
      baselineRecords: [legacyTrial1, newerTrial1, baseDisjoint],
      candidateRecords: [candTrial1, candDisjoint],
      baselineDir: "/tmp/before",
      candidateDir: "/tmp/after",
    });

    // legacyTrial1 and newerTrial1 collapse into one trial #1 (latest wins -> 100).
    expect(diff.baselineRuns).toBe(2);
    expect(diff.overall.baseline?.avgScore).toBe(100);
    expect(diff.overall.delta?.avgScoreDelta).toBe(0);

    const disjointCell = diff.cells.find((c) => c.key === "provider/model-b::scenario-2");
    expect(disjointCell?.classification).toBe("unaligned");
    expect(disjointCell?.scoreDelta).toBeNull();
  });

  it("deduplicates single-run and multi-run retries for trial #1 when reading results.jsonl", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "spirit-eval-dedupe-test-"));
    try {
      const failedSingleRun = makeArtifact({
        cellId: "provider/model-a::scenario-1",
        runIndex: 1,
        status: "failed",
        score: 0,
        passed: false,
      });
      const retriedMultiRun = makeArtifact({
        cellId: "provider/model-a::scenario-1#1",
        runIndex: 1,
        status: "completed",
        score: 100,
        passed: true,
      });
      await writeFile(
        path.join(tempDir, "results.jsonl"),
        `${JSON.stringify(failedSingleRun)}\n${JSON.stringify(retriedMultiRun)}\n`,
        "utf8",
      );

      const records = await readEvalResultsJsonl(tempDir, { requireFile: true });
      expect(records).toHaveLength(1);
      expect(records[0]?.status).toBe("completed");
      expect(records[0]?.score).toBe(100);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});
