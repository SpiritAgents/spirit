import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { CODE_MODE_EVAL_MODELS, CODE_MODE_EVAL_MODES } from "./models.mjs";
import { generateEvalReportAndCharts } from "./report-and-chart.mjs";
import { verifySandboxPreflight } from "./sandbox.mjs";
import { CODE_MODE_EVAL_SCENARIOS } from "./scenarios.mjs";

const evalDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(evalDir, "..", "..");
const workerScript = path.join(evalDir, "worker-run.mjs");

async function main() {
  const options = parseArgs(process.argv.slice(2));

  console.log("[eval] Running macOS sandbox-exec preflight isolation check...");
  const preflight = await verifySandboxPreflight(repoRoot);
  console.log(`[eval] Sandbox preflight PASSED: ${preflight.checks.join(", ")}`);
  if (options.preflightOnly) {
    return;
  }

  const timestamp = new Date().toISOString().replaceAll(/[:.]/gu, "-").slice(0, 19);
  const outputDir = options.outputDir
    ? path.resolve(options.outputDir)
    : path.join(repoRoot, "tmp", `cm-eval-${timestamp}`);
  // Keep run scratch root short so macOS Unix task-owner sockets stay well below 104 bytes.
  const scratchRoot = path.join(repoRoot, "tmp", `cme-${timestamp.slice(-8)}`);
  const artifactsDir = path.join(outputDir, "artifacts");
  const resultsJsonlPath = path.join(outputDir, "results.jsonl");

  await Promise.all([
    mkdir(artifactsDir, { recursive: true }),
    mkdir(scratchRoot, { recursive: true }),
  ]);

  let dryRunServer;
  let dryRunApiBase;
  if (options.dryRun) {
    const started = await startDryRunFakeServer();
    dryRunServer = started.server;
    dryRunApiBase = started.apiBase;
    console.log(`[eval] Dry-run fake provider listening on ${dryRunApiBase}`);
  } else if (!process.env.AI_GATEWAY_API_KEY) {
    throw new Error("Missing AI_GATEWAY_API_KEY environment variable (pass via Keychain lookup).");
  }

  const selectedModels = options.models
    ? CODE_MODE_EVAL_MODELS.filter((m) => options.models.includes(m.id))
    : CODE_MODE_EVAL_MODELS;
  const selectedModes = options.modes
    ? CODE_MODE_EVAL_MODES.filter((m) => options.modes.includes(m))
    : CODE_MODE_EVAL_MODES;
  const selectedScenarios = options.scenarios
    ? CODE_MODE_EVAL_SCENARIOS.filter((s) => options.scenarios.includes(s.id))
    : CODE_MODE_EVAL_SCENARIOS;

  // Load previously completed cells when resuming.
  const completedMap = new Map();
  if (existsSync(resultsJsonlPath)) {
    const raw = await readFile(resultsJsonlPath, "utf8");
    for (const line of raw.split(/\r?\n/u)) {
      if (!line.trim()) continue;
      try {
        const entry = JSON.parse(line);
        if (entry.cellId && entry.status === "completed") {
          completedMap.set(entry.cellId, entry);
        }
      } catch {
        // ignore partial line
      }
    }
    if (completedMap.size > 0) {
      console.log(`[eval] Resuming: ${completedMap.size} completed cells already recorded.`);
    }
  }

  const jobs = [];
  let seq = 1;
  for (const scenario of selectedScenarios) {
    for (const mode of selectedModes) {
      for (const model of selectedModels) {
        const cellId = `${model.id}::${mode}::${scenario.id}`;
        const index = seq++;
        if (completedMap.has(cellId)) continue;
        jobs.push({ index, cellId, model, mode, scenario });
      }
    }
  }

  const totalCells = selectedModels.length * selectedModes.length * selectedScenarios.length;
  console.log(
    `[eval] Matrix: ${selectedModels.length} models × ${selectedModes.length} modes × ${selectedScenarios.length} scenarios = ${totalCells} cells (${jobs.length} to run, concurrency=${options.concurrency}, budgetCap=$${options.budgetUsd})`,
  );

  let cumulativeCostUsd = [...completedMap.values()].reduce(
    (sum, item) => sum + Number(item.metrics?.costUsd ?? 0),
    0,
  );
  let budgetTripped = false;
  let completedCount = completedMap.size;
  let nextJobIndex = 0;

  async function runOneJob(job) {
    if (budgetTripped) return;
    const safeName = `${String(job.index).padStart(3, "0")}-${job.model.id.replaceAll("/", "_")}-${job.mode}-${job.scenario.id}`;
    const runDir = path.join(scratchRoot, `r${job.index}`);
    const artifactPath = path.join(artifactsDir, `${safeName}.json`);

    const workerArgs = [
      workerScript,
      "--model",
      job.model.id,
      "--mode",
      job.mode,
      "--scenario",
      job.scenario.id,
      "--run-dir",
      runDir,
      "--eval-root",
      scratchRoot,
      "--repo-root",
      repoRoot,
      "--artifact-path",
      artifactPath,
      "--timeout-ms",
      String(options.timeoutMs),
      ...(options.dryRun ? ["--dry-run", "--dry-run-api-base", dryRunApiBase] : []),
    ];

    const startedAt = Date.now();
    const outcome = await spawnWorker(workerArgs, options.timeoutMs + 30_000);
    completedCount += 1;

    let artifact;
    if (existsSync(artifactPath)) {
      artifact = JSON.parse(await readFile(artifactPath, "utf8"));
    } else {
      artifact = {
        cellId: job.cellId,
        modelId: job.model.id,
        modelLabel: job.model.label,
        effort: job.model.effort,
        mode: job.mode,
        scenarioId: job.scenario.id,
        scenarioCategory: job.scenario.category,
        status: "failed",
        error: outcome.stderr.slice(0, 800) || `Worker exited with code ${outcome.code}`,
        score: 0,
        maxScore: 100,
        passed: false,
        checks: [],
        metrics: {
          durationMs: Date.now() - startedAt,
          ttftMs: null,
          llmRounds: 0,
          toolCalls: 0,
          failedToolCalls: 0,
          syntaxErrors: 0,
          runtimeErrors: 0,
          editMismatchErrors: 0,
          discoveryCalls: 0,
          concurrentCodeCalls: 0,
          inputTokens: 0,
          cachedInputTokens: 0,
          outputTokens: 0,
          reasoningTokens: 0,
          reasoningSegmentsCount: 0,
          reasoningChars: 0,
          costUsd: 0,
        },
        roundUsages: [],
        timeline: [],
        reasoningSegments: [],
        assistantText: "",
      };
      await writeFile(artifactPath, JSON.stringify(artifact, null, 2), "utf8");
    }

    cumulativeCostUsd += Number(artifact.metrics?.costUsd ?? 0);
    await appendFile(resultsJsonlPath, `${JSON.stringify(artifact)}\n`, "utf8");

    console.log(
      `[eval] (${completedCount}/${totalCells}) ${job.model.shortLabel} | ${job.mode} | ${job.scenario.id} -> score=${artifact.score}/100 status=${artifact.status} rounds=${artifact.metrics.llmRounds} tools=${artifact.metrics.toolCalls} time=${(artifact.metrics.durationMs / 1000).toFixed(1)}s cost=$${artifact.metrics.costUsd.toFixed(4)} (cum=$${cumulativeCostUsd.toFixed(2)})`,
    );

    if (cumulativeCostUsd >= options.budgetUsd) {
      budgetTripped = true;
      console.warn(
        `[eval] Budget guardrail reached ($${cumulativeCostUsd.toFixed(2)} >= $${options.budgetUsd}). Halting remaining cells.`,
      );
    }
  }

  try {
    const workers = Array.from({ length: Math.min(options.concurrency, Math.max(1, jobs.length)) }, async () => {
      while (!budgetTripped) {
        const idx = nextJobIndex++;
        if (idx >= jobs.length) break;
        await runOneJob(jobs[idx]);
      }
    });
    await Promise.all(workers);

    console.log("[eval] Generating analysis report and score-jump charts...");
    const reportOutputs = await generateEvalReportAndCharts(outputDir);
    console.log(`[eval] Done! Output dir: ${outputDir}`);
    console.log(`[eval] Report: ${reportOutputs.reportPath}`);
    console.log(`[eval] Chart SVG: ${reportOutputs.svgPath}`);
    if (reportOutputs.pngPath) {
      console.log(`[eval] Chart PNG: ${reportOutputs.pngPath}`);
    }
    console.log(`[eval] Total spend: $${cumulativeCostUsd.toFixed(4)}`);
  } finally {
    if (dryRunServer) {
      await new Promise((resolve) => dryRunServer.close(resolve));
    }
  }
}

function spawnWorker(workerArgs, hardTimeoutMs) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, workerArgs, {
      cwd: repoRoot,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
    });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
    }, hardTimeoutMs);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

async function startDryRunFakeServer() {
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length > 0 ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
    const tools = body.tools ?? [];
    const hasExecute = tools.some((t) => t.function?.name === "execute");
    const lastMsg = body.messages?.[body.messages.length - 1];
    const isToolReply = lastMsg?.role === "tool";

    if (body.stream !== true) {
      if (!isToolReply && hasExecute) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            id: "dry-1",
            object: "chat.completion",
            created: 0,
            model: body.model,
            choices: [
              {
                index: 0,
                message: {
                  role: "assistant",
                  content: null,
                  reasoning_content: "Dry run thinking: executing quick workspace probe.",
                  tool_calls: [
                    {
                      id: "call_dry_1",
                      type: "function",
                      function: {
                        name: "execute",
                        arguments: JSON.stringify({
                          code: "const files = await tools.glob({ pattern: '**/*' }); return { files };",
                        }),
                      },
                    },
                  ],
                },
                finish_reason: "tool_calls",
              },
            ],
            usage: { prompt_tokens: 500, completion_tokens: 40, total_tokens: 540 },
          }),
        );
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          id: "dry-2",
          object: "chat.completion",
          created: 0,
          model: body.model,
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: "Dry run completed." },
              finish_reason: "stop",
            },
          ],
          usage: { prompt_tokens: 520, completion_tokens: 15, total_tokens: 535 },
        }),
      );
      return;
    }

    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
    if (!isToolReply && hasExecute) {
      const argsJson = JSON.stringify({
        code: "const files = await tools.glob({ pattern: '**/*' }); return { files };",
      });
      res.write(
        `data: ${JSON.stringify({
          id: "dry-s1",
          object: "chat.completion.chunk",
          created: 0,
          model: body.model,
          choices: [{ index: 0, delta: { role: "assistant", reasoning_content: "Planning Code Mode probe." }, finish_reason: null }],
        })}\n\n`,
      );
      res.write(
        `data: ${JSON.stringify({
          id: "dry-s1",
          object: "chat.completion.chunk",
          created: 0,
          model: body.model,
          choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "call_dry_1", type: "function", function: { name: "execute", arguments: argsJson } }] }, finish_reason: null }],
        })}\n\n`,
      );
      res.write(
        `data: ${JSON.stringify({
          id: "dry-s1",
          object: "chat.completion.chunk",
          created: 0,
          model: body.model,
          choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
          usage: { prompt_tokens: 500, completion_tokens: 40, total_tokens: 540 },
        })}\n\n`,
      );
      res.write("data: [DONE]\n\n");
      res.end();
      return;
    }
    res.write(
      `data: ${JSON.stringify({
        id: "dry-s2",
        object: "chat.completion.chunk",
        created: 0,
        model: body.model,
        choices: [{ index: 0, delta: { role: "assistant", reasoning_content: "Summarizing final response." }, finish_reason: null }],
      })}\n\n`,
    );
    res.write(
      `data: ${JSON.stringify({
        id: "dry-s2",
        object: "chat.completion.chunk",
        created: 0,
        model: body.model,
        choices: [{ index: 0, delta: { content: "Dry run stream complete." }, finish_reason: null }],
      })}\n\n`,
    );
    res.write(
      `data: ${JSON.stringify({
        id: "dry-s2",
        object: "chat.completion.chunk",
        created: 0,
        model: body.model,
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        usage: { prompt_tokens: 520, completion_tokens: 20, total_tokens: 540 },
      })}\n\n`,
    );
    res.write("data: [DONE]\n\n");
    res.end();
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return { server, apiBase: `http://127.0.0.1:${port}/v1` };
}

function parseArgs(argv) {
  const out = {
    preflightOnly: false,
    dryRun: false,
    concurrency: 4,
    budgetUsd: 100,
    timeoutMs: 240_000,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--preflight-only") out.preflightOnly = true;
    else if (arg === "--dry-run") out.dryRun = true;
    else if (arg === "--output-dir") out.outputDir = argv[++i];
    else if (arg === "--concurrency") out.concurrency = Math.max(1, Number(argv[++i]));
    else if (arg === "--budget-usd") out.budgetUsd = Number(argv[++i]);
    else if (arg === "--timeout-ms") out.timeoutMs = Number(argv[++i]);
    else if (arg === "--models") out.models = argv[++i].split(",").map((s) => s.trim()).filter(Boolean);
    else if (arg === "--modes") out.modes = argv[++i].split(",").map((s) => s.trim()).filter(Boolean);
    else if (arg === "--scenarios") out.scenarios = argv[++i].split(",").map((s) => s.trim()).filter(Boolean);
  }
  return out;
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exit(1);
});
