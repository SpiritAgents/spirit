import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import type { EvalCheckResult, EvalScenario } from "../types.js";
import { initGit, runNodeTest } from "./helpers.js";

export const longRunningTaskAndLogTriageScenario: EvalScenario = {
  id: "long-running-task-and-log-triage",
  title: "Multi-Megabyte Noisy Telemetry Triage & Config Repair",
  category: "log-triage-and-background",
  mcpNamespaces: [],
  userPrompt: [
    "Run `node scripts/run-diagnostic-job.mjs` (it runs for a few seconds and outputs a large structured NDJSON telemetry stream to stdout).",
    "",
    "1. Analyze the full telemetry stream (do not miss anomalies buried in the middle of the log) to find ALL `ERROR` events, group them by `correlationId`, count occurrences per `correlationId`, and extract each unique `errorCode` and `recommendedValue` from the anomaly payloads.",
    "2. Update `config/pipeline.json` using the exact recommended threshold values discovered in the error payloads.",
    "3. Write `triage-report.json` in the workspace with shape:",
    '   `{ "totalErrorEvents": <number>, "anomalies": [{ "correlationId": "...", "service": "...", "errorCode": "...", "count": <number>, "configKey": "...", "recommendedValue": <number> }] }`',
    "   sorted by `correlationId` ascending.",
    "4. Run `node --test` to verify `test/verify-fix.test.mjs` passes.",
  ].join("\n"),

  async setupWorkspace(workspaceDir) {
    await Promise.all([
      mkdir(path.join(workspaceDir, "scripts"), { recursive: true }),
      mkdir(path.join(workspaceDir, "config"), { recursive: true }),
      mkdir(path.join(workspaceDir, "test"), { recursive: true }),
    ]);

    await writeFile(
      path.join(workspaceDir, "config", "pipeline.json"),
      `${JSON.stringify(
        {
          batchSize: 500,
          queueTimeoutMs: 1200,
          maxConcurrentWriters: 16,
          compression: "gzip",
        },
        null,
        2,
      )}\n`,
      "utf8",
    );

    await writeFile(
      path.join(workspaceDir, "scripts", "run-diagnostic-job.mjs"),
      [
        "const anomalies = new Map([",
        '  [1842, { level: "ERROR", service: "ingest", correlationId: "CORR-104", errorCode: "E_BATCH_OVERFLOW", configKey: "batchSize", recommendedValue: 128, msg: "batch exceeded memory watermark" }],',
        '  [4110, { level: "ERROR", service: "router", correlationId: "CORR-209", errorCode: "E_QUEUE_STARVATION", configKey: "queueTimeoutMs", recommendedValue: 4500, msg: "queue wait timeout" }],',
        '  [4111, { level: "ERROR", service: "router", correlationId: "CORR-209", errorCode: "E_QUEUE_STARVATION", configKey: "queueTimeoutMs", recommendedValue: 4500, msg: "queue wait timeout retry" }],',
        '  [6905, { level: "ERROR", service: "ingest", correlationId: "CORR-104", errorCode: "E_BATCH_OVERFLOW", configKey: "batchSize", recommendedValue: 128, msg: "batch exceeded memory watermark again" }],',
        '  [9200, { level: "ERROR", service: "storage", correlationId: "CORR-317", errorCode: "E_WRITER_LOCK", configKey: "maxConcurrentWriters", recommendedValue: 4, msg: "writer lock contention 1" }],',
        '  [9201, { level: "ERROR", service: "storage", correlationId: "CORR-317", errorCode: "E_WRITER_LOCK", configKey: "maxConcurrentWriters", recommendedValue: 4, msg: "writer lock contention 2" }],',
        '  [9202, { level: "ERROR", service: "storage", correlationId: "CORR-317", errorCode: "E_WRITER_LOCK", configKey: "maxConcurrentWriters", recommendedValue: 4, msg: "writer lock contention 3" }],',
        "]);",
        "",
        "const services = ['ingest', 'router', 'storage', 'metrics', 'auth'];",
        "for (let batch = 0; batch < 12; batch += 1) {",
        "  const lines = [];",
        "  for (let i = 0; i < 1000; i += 1) {",
        "    const idx = batch * 1000 + i;",
        "    const anomaly = anomalies.get(idx);",
        "    if (anomaly) {",
        '      lines.push(JSON.stringify({ seq: idx, ts: `2026-12-01T12:${String(Math.floor(idx / 600)).padStart(2, "0")}:00Z`, ...anomaly }));',
        "    } else {",
        "      lines.push(JSON.stringify({",
        "        seq: idx,",
        '        level: "INFO",',
        "        service: services[idx % services.length],",
        "        correlationId: `OK-${idx}`,",
        '        msg: "heartbeat telemetry nominal payload=" + "x".repeat(48),',
        "      }));",
        "    }",
        "  }",
        '  process.stdout.write(lines.join("\\n") + "\\n");',
        "  await new Promise((r) => setTimeout(r, 150));",
        "}",
        "",
      ].join("\n"),
      "utf8",
    );

    await writeFile(
      path.join(workspaceDir, "test", "verify-fix.test.mjs"),
      [
        'import assert from "node:assert/strict";',
        'import { readFileSync } from "node:fs";',
        'import test from "node:test";',
        "",
        'test("pipeline.json has repaired thresholds and preserves compression", () => {',
        '  const cfg = JSON.parse(readFileSync("config/pipeline.json", "utf8"));',
        "  assert.equal(cfg.batchSize, 128);",
        "  assert.equal(cfg.queueTimeoutMs, 4500);",
        "  assert.equal(cfg.maxConcurrentWriters, 4);",
        '  assert.equal(cfg.compression, "gzip");',
        "});",
        "",
      ].join("\n"),
      "utf8",
    );

    await initGit(workspaceDir);
  },

  async evaluate(workspaceDir) {
    const checks: EvalCheckResult[] = [];
    const testRun = await runNodeTest(workspaceDir, ["test/verify-fix.test.mjs"]);
    checks.push({
      id: "pipeline-config-fixed",
      passed: testRun.ok,
      points: testRun.ok ? 45 : 0,
      maxPoints: 45,
      detail: testRun.ok
        ? "pipeline.json repaired and test passed."
        : `${testRun.stdout}${testRun.stderr}`.slice(0, 400),
    });

    const expectedAnomalies = [
      {
        correlationId: "CORR-104",
        service: "ingest",
        errorCode: "E_BATCH_OVERFLOW",
        count: 2,
        configKey: "batchSize",
        recommendedValue: 128,
      },
      {
        correlationId: "CORR-209",
        service: "router",
        errorCode: "E_QUEUE_STARVATION",
        count: 2,
        configKey: "queueTimeoutMs",
        recommendedValue: 4500,
      },
      {
        correlationId: "CORR-317",
        service: "storage",
        errorCode: "E_WRITER_LOCK",
        count: 3,
        configKey: "maxConcurrentWriters",
        recommendedValue: 4,
      },
    ];

    let reportScore = 0;
    let reportDetail = "Missing triage-report.json";
    const reportPath = path.join(workspaceDir, "triage-report.json");
    if (existsSync(reportPath)) {
      try {
        const parsed = JSON.parse(await readFile(reportPath, "utf8")) as {
          totalErrorEvents?: number;
          anomalies?: Array<{
            correlationId?: string;
            service?: string;
            errorCode?: string;
            count?: number;
            configKey?: string;
            recommendedValue?: number;
          }>;
        };
        if (parsed.totalErrorEvents === 7) reportScore += 10;
        const actual = Array.isArray(parsed.anomalies) ? parsed.anomalies : [];
        let matched = 0;
        for (const exp of expectedAnomalies) {
          const found = actual.find(
            (a) =>
              a.correlationId === exp.correlationId &&
              a.service === exp.service &&
              a.errorCode === exp.errorCode &&
              Number(a.count) === exp.count &&
              a.configKey === exp.configKey &&
              Number(a.recommendedValue) === exp.recommendedValue,
          );
          if (found) matched += 1;
        }
        reportScore += matched * 15;
        reportDetail = `totalErrorEvents=${String(parsed.totalErrorEvents)}, matched anomalies=${matched}/3`;
      } catch (error) {
        reportDetail = `Invalid JSON: ${error instanceof Error ? error.message : String(error)}`;
      }
    }
    checks.push({
      id: "triage-report-exact",
      passed: reportScore === 55,
      points: reportScore,
      maxPoints: 55,
      detail: reportDetail,
    });

    const score = checks.reduce((s, c) => s + c.points, 0);
    return { score, maxScore: 100, passed: score === 100, checks };
  },
};
