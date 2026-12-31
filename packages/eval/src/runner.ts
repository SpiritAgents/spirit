import { execFile as execFileCallback, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { appendFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { resolveSelectedModels } from "./models.js";
import {
  canonicalTrialKey,
  generateEvalReportAndCharts,
  type EvalReportOutputs,
} from "./report.js";
import { verifySandboxPreflight } from "./sandbox.js";
import { resolveSelectedScenarios, type EvalSuiteName } from "./scenarios/index.js";
import type { EvalCellArtifact, EvalGitMetadata, EvalModelSpec, EvalScenario } from "./types.js";

const execFile = promisify(execFileCallback);

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const defaultRepoRoot = path.resolve(currentDir, "..", "..", "..");
const workerScript = path.join(currentDir, "worker.js");

export interface EvalRunnerOptions {
  repoRoot?: string;
  models?: string[];
  scenarios?: string[];
  suite?: EvalSuiteName;
  effort?: string;
  runs?: number;
  enableProviderTools?: boolean;
  site?: string;
  outputDir?: string;
  concurrency?: number;
  budgetUsd?: number;
  timeoutMs?: number;
  dryRun?: boolean;
  preflightOnly?: boolean;
  keepScratch?: boolean;
  fresh?: boolean;
}

export interface EvalRunResult {
  outputDir: string;
  totalCostUsd: number;
  completedCells: number;
  failedCells: number;
  budgetTripped: boolean;
  report: EvalReportOutputs;
}

interface EvalJob {
  index: number;
  runIndex: number;
  cellId: string;
  model: EvalModelSpec;
  scenario: EvalScenario;
}

const SAFE_WORKER_ENV_VARS = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "TERM",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TMPDIR",
  "TZ",
  "NO_COLOR",
  "CI",
];

/**
 * Build a minimal allowlisted environment for one eval worker so unrelated host
 * credentials in the caller's shell can never leak to evaluated models.
 */
export function buildAllowlistedWorkerEnv(
  sourceEnv: NodeJS.ProcessEnv,
  apiKeyEnv?: string,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of SAFE_WORKER_ENV_VARS) {
    const value = sourceEnv[key];
    if (value !== undefined) {
      env[key] = value;
    }
  }
  if (apiKeyEnv && sourceEnv[apiKeyEnv] !== undefined) {
    env[apiKeyEnv] = sourceEnv[apiKeyEnv];
  }
  // Prevent git inside sandboxed shells from probing $HOME/.gitconfig (blocked by Seatbelt).
  env.GIT_CONFIG_GLOBAL = "/dev/null";
  env.GIT_CONFIG_NOSYSTEM = "1";
  return env;
}

export async function runEvalMatrix(options: EvalRunnerOptions): Promise<EvalRunResult | null> {
  const repoRoot = path.resolve(options.repoRoot ?? defaultRepoRoot);
  const concurrency = Math.max(1, options.concurrency ?? 4);
  const budgetUsd = options.budgetUsd ?? 100;
  const timeoutMs = options.timeoutMs ?? 240_000;
  const runsPerPair = Math.max(1, Math.floor(options.runs ?? 1));

  console.log("[eval] Running macOS sandbox-exec preflight isolation check...");
  const preflight = await verifySandboxPreflight(repoRoot);
  console.log(`[eval] Sandbox preflight PASSED: ${preflight.checks.join(", ")}`);
  if (options.preflightOnly) {
    return null;
  }

  const selectedModels = resolveSelectedModels(options.models, {
    repoRoot,
    ...(options.effort !== undefined ? { effortOverride: options.effort } : {}),
  });
  const selectedScenarios = resolveSelectedScenarios({
    ...(options.scenarios !== undefined ? { scenarios: options.scenarios } : {}),
    ...(options.suite !== undefined ? { suite: options.suite } : {}),
  });

  const timestamp = new Date().toISOString().replaceAll(/[:.]/gu, "-").slice(0, 19);
  const outputDir = options.outputDir
    ? path.resolve(options.outputDir)
    : path.join(repoRoot, "tmp", `eval-${timestamp}`);
  // Keep scratch root short (<104-byte macOS Unix socket path limit) and collision-free across concurrent runs.
  const scratchRoot = path.join(repoRoot, "tmp", `ev-${randomUUID().slice(0, 8)}`);
  const artifactsDir = path.join(outputDir, "artifacts");
  const resultsJsonlPath = path.join(outputDir, "results.jsonl");

  await Promise.all([
    mkdir(artifactsDir, { recursive: true }),
    mkdir(scratchRoot, { recursive: true }),
  ]);

  if (options.fresh && existsSync(resultsJsonlPath)) {
    await rm(resultsJsonlPath, { force: true });
  }

  let dryRunServer: Server | undefined;
  let dryRunApiBase: string | undefined;
  if (options.dryRun) {
    const started = await startDryRunFakeServer();
    dryRunServer = started.server;
    dryRunApiBase = started.apiBase;
    console.log(`[eval] Dry-run fake provider listening on ${dryRunApiBase}`);
  } else {
    const requiredEnvVars = [...new Set(selectedModels.map((m) => m.apiKeyEnv))];
    const missingEnvVars = requiredEnvVars.filter((name) => !process.env[name]);
    if (missingEnvVars.length > 0) {
      throw new Error(
        `Missing required API key environment variable(s): ${missingEnvVars.join(", ")}.`,
      );
    }
  }

  const gitMeta = await captureGitMetadata(repoRoot);

  // Resume completed cells if results.jsonl already exists (keyed by canonical trialKey
  // so resuming with a different --runs value never duplicates trial #1, while spend from
  // ALL prior attempts counts toward the budget guardrail).
  const completedMap = new Map<string, EvalCellArtifact>();
  let cumulativeCostUsd = 0;
  if (existsSync(resultsJsonlPath)) {
    const raw = await readFile(resultsJsonlPath, "utf8");
    for (const line of raw.split(/\r?\n/u)) {
      if (!line.trim()) continue;
      try {
        const entry = JSON.parse(line) as EvalCellArtifact;
        cumulativeCostUsd += Number(entry.metrics?.costUsd ?? 0);
        if (entry.modelId && entry.scenarioId && entry.status === "completed") {
          completedMap.set(canonicalTrialKey(entry), entry);
        }
      } catch {
        // ignore partial line
      }
    }
    if (completedMap.size > 0 || cumulativeCostUsd > 0) {
      console.log(
        `[eval] Resuming: ${completedMap.size} completed cells recorded, prior spend $${cumulativeCostUsd.toFixed(4)}.`,
      );
    }
  }

  const jobs: EvalJob[] = [];
  let seq = 1;
  for (let runIndex = 1; runIndex <= runsPerPair; runIndex += 1) {
    for (const scenario of selectedScenarios) {
      for (const model of selectedModels) {
        const cellId =
          runsPerPair > 1
            ? `${model.id}::${scenario.id}#${runIndex}`
            : `${model.id}::${scenario.id}`;
        const index = seq++;
        if (
          completedMap.has(
            canonicalTrialKey({ modelId: model.id, scenarioId: scenario.id, runIndex }),
          )
        ) {
          continue;
        }
        jobs.push({ index, runIndex, cellId, model, scenario });
      }
    }
  }

  const totalCells = selectedModels.length * selectedScenarios.length * runsPerPair;
  console.log(
    `[eval] Matrix: ${selectedModels.length} models × ${selectedScenarios.length} scenarios${runsPerPair > 1 ? ` × ${runsPerPair} runs` : ""} = ${totalCells} cells (${jobs.length} to run, concurrency=${concurrency}, budgetCap=$${budgetUsd})`,
  );

  let budgetTripped = cumulativeCostUsd >= budgetUsd;
  if (budgetTripped && jobs.length > 0) {
    console.warn(
      `[eval] Prior spend ($${cumulativeCostUsd.toFixed(2)}) already meets or exceeds budget guardrail ($${budgetUsd}). Skipping remaining ${jobs.length} cell(s).`,
    );
  }
  let completedCount = completedMap.size;
  let failedCells = 0;
  let nextJobIndex = 0;

  // Serialize JSONL appends across concurrent workers so large lines never interleave.
  let resultsWriteChain: Promise<void> = Promise.resolve();
  const appendResultRecord = (record: EvalCellArtifact): Promise<void> => {
    const next = resultsWriteChain.then(() =>
      appendFile(resultsJsonlPath, `${JSON.stringify(record)}\n`, "utf8"),
    );
    resultsWriteChain = next.catch(() => {});
    return next;
  };

  async function runOneJob(job: EvalJob): Promise<void> {
    if (budgetTripped) return;
    const safeModel = job.model.id.replaceAll(/[/:@]/gu, "_");
    const runSuffix = runsPerPair > 1 ? `-run${job.runIndex}` : "";
    const safeName = `${String(job.index).padStart(3, "0")}-${safeModel}-${job.scenario.id}${runSuffix}`;
    const runDir = path.join(scratchRoot, `r${job.index}`);
    const artifactPath = path.join(artifactsDir, `${safeName}.json`);

    // Remove any stale artifact from an earlier attempt so a worker crash cannot replay stale output.
    await rm(artifactPath, { force: true });

    const workerArgs = [
      workerScript,
      "--model",
      job.model.id,
      "--scenario",
      job.scenario.id,
      "--cell-id",
      job.cellId,
      "--run-index",
      String(job.runIndex),
      "--run-dir",
      runDir,
      "--eval-root",
      scratchRoot,
      "--repo-root",
      repoRoot,
      "--artifact-path",
      artifactPath,
      "--timeout-ms",
      String(timeoutMs),
      ...(job.model.effort !== undefined ? ["--effort", job.model.effort] : []),
      ...(options.enableProviderTools ? ["--enable-provider-tools"] : []),
      ...(options.site ? ["--site", options.site] : []),
      ...(options.dryRun && dryRunApiBase
        ? ["--dry-run", "--dry-run-api-base", dryRunApiBase]
        : []),
      ...(gitMeta.commit ? ["--git-commit", gitMeta.commit] : []),
      ...(gitMeta.branch ? ["--git-branch", gitMeta.branch] : []),
      ...(gitMeta.dirty ? ["--git-dirty"] : []),
    ];

    const startedAt = Date.now();
    const workerEnv = buildAllowlistedWorkerEnv(
      process.env,
      options.dryRun ? undefined : job.model.apiKeyEnv,
    );
    const outcome = await spawnWorker(workerArgs, repoRoot, workerEnv, timeoutMs + 30_000);
    completedCount += 1;

    let artifact: EvalCellArtifact;
    if (outcome.code === 0 && existsSync(artifactPath)) {
      artifact = JSON.parse(await readFile(artifactPath, "utf8")) as EvalCellArtifact;
    } else {
      artifact = {
        cellId: job.cellId,
        runIndex: job.runIndex,
        modelId: job.model.id,
        modelName: job.model.modelName ?? job.model.id,
        modelLabel: job.model.label,
        providerId: job.model.providerId,
        providerToolsEnabled: Boolean(
          options.enableProviderTools || job.scenario.enableProviderTools,
        ),
        effort: job.model.effort ?? null,
        scenarioId: job.scenario.id,
        scenarioCategory: job.scenario.category,
        status: "failed",
        error: outcome.stderr.slice(0, 800) || `Worker exited with code ${String(outcome.code)}`,
        score: 0,
        maxScore: 100,
        passed: false,
        checks: [],
        metrics: {
          durationMs: Date.now() - startedAt,
          ttftMs: null,
          llmRounds: 0,
          executeCalls: 0,
          innerToolCalls: 0,
          toolCalls: 0,
          failedToolCalls: 0,
          failedExecuteCalls: 0,
          failedInnerToolCalls: 0,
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
        git: gitMeta,
      };
      await writeFile(artifactPath, JSON.stringify(artifact, null, 2), "utf8");
    }

    if (artifact.status !== "completed") {
      failedCells += 1;
    }

    cumulativeCostUsd += Number(artifact.metrics?.costUsd ?? 0);
    await appendResultRecord(artifact);

    const runTag = runsPerPair > 1 ? ` #${job.runIndex}` : "";
    console.log(
      `[eval] (${completedCount}/${totalCells}) ${job.model.shortLabel} | ${job.scenario.id}${runTag} -> score=${artifact.score}/100 status=${artifact.status} rounds=${artifact.metrics.llmRounds} exec=${artifact.metrics.executeCalls} tools=${artifact.metrics.toolCalls} time=${(artifact.metrics.durationMs / 1000).toFixed(1)}s cost=$${artifact.metrics.costUsd.toFixed(4)} (cum=$${cumulativeCostUsd.toFixed(2)})`,
    );

    if (cumulativeCostUsd >= budgetUsd) {
      budgetTripped = true;
      console.warn(
        `[eval] Budget guardrail reached ($${cumulativeCostUsd.toFixed(2)} >= $${budgetUsd}). Halting remaining cells.`,
      );
    }
  }

  try {
    const workers = Array.from(
      { length: Math.min(concurrency, Math.max(1, jobs.length)) },
      async () => {
        while (!budgetTripped) {
          const idx = nextJobIndex++;
          const job = jobs[idx];
          if (!job) break;
          await runOneJob(job);
        }
      },
    );
    await Promise.all(workers);

    console.log("[eval] Generating analysis report and score charts...");
    const report = await generateEvalReportAndCharts(outputDir);
    console.log(`[eval] Done! Output dir: ${outputDir}`);
    console.log(`[eval] Report: ${report.reportPath}`);
    console.log(`[eval] Chart SVG: ${report.svgPath}`);
    if (report.pngPath) {
      console.log(`[eval] Chart PNG: ${report.pngPath}`);
    }
    console.log(`[eval] Total spend: $${cumulativeCostUsd.toFixed(4)}`);

    return {
      outputDir,
      totalCostUsd: cumulativeCostUsd,
      completedCells: completedCount - failedCells,
      failedCells,
      budgetTripped,
      report,
    };
  } finally {
    if (dryRunServer) {
      await new Promise<void>((resolve) => dryRunServer.close(() => resolve()));
    }
    if (!options.keepScratch && failedCells === 0) {
      await rm(scratchRoot, { recursive: true, force: true }).catch(() => {});
    } else if (failedCells > 0 && !options.keepScratch) {
      console.log(`[eval] Preserved scratch workspaces for failed cells: ${scratchRoot}`);
    }
  }
}

async function captureGitMetadata(repoRoot: string): Promise<EvalGitMetadata> {
  try {
    const [commitRes, branchRes, statusRes] = await Promise.all([
      execFile("git", ["rev-parse", "--short=12", "HEAD"], { cwd: repoRoot, encoding: "utf8" }),
      execFile("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: repoRoot, encoding: "utf8" }),
      execFile("git", ["status", "--porcelain"], { cwd: repoRoot, encoding: "utf8" }),
    ]);
    return {
      commit: commitRes.stdout.trim(),
      branch: branchRes.stdout.trim(),
      dirty: statusRes.stdout.trim().length > 0,
    };
  } catch {
    return {};
  }
}

function killWorkerProcessTree(child: ReturnType<typeof spawn>, detached: boolean): void {
  const pid = child.pid;
  if (detached && typeof pid === "number" && pid > 0) {
    try {
      process.kill(-pid, "SIGKILL");
      return;
    } catch {
      // Fall through to direct child.kill when the group already exited.
    }
  }
  try {
    child.kill("SIGKILL");
  } catch {
    // Ignore ESRCH when the process already exited.
  }
}

function spawnWorker(
  workerArgs: string[],
  repoRoot: string,
  workerEnv: NodeJS.ProcessEnv,
  hardTimeoutMs: number,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const detached = process.platform !== "win32";
    const child = spawn(process.execPath, workerArgs, {
      cwd: repoRoot,
      env: workerEnv,
      stdio: ["ignore", "pipe", "pipe"],
      detached,
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timedOut = false;

    const finish = (code: number | null, extraError?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (extraError) {
        stderr = stderr ? `${stderr}\n${extraError}` : extraError;
      }
      resolve({ code, stdout, stderr });
    };

    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (error: Error) => {
      finish(null, `Worker process error: ${error.message}`);
    });
    const timer = setTimeout(() => {
      if (settled || child.exitCode !== null || child.signalCode !== null) return;
      timedOut = true;
      killWorkerProcessTree(child, detached);
    }, hardTimeoutMs);
    child.on("close", (code) => {
      finish(code, timedOut ? `Worker exceeded hard timeout (${hardTimeoutMs}ms)` : undefined);
    });
  });
}

async function startDryRunFakeServer(): Promise<{ server: Server; apiBase: string }> {
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const body =
      chunks.length > 0
        ? (JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
            model?: string;
            stream?: boolean;
            tools?: Array<{ function?: { name?: string } }>;
            messages?: Array<{ role?: string; content?: unknown }>;
          })
        : {};
    const tools = body.tools ?? [];
    const hasExecute = tools.some((t) => t.function?.name === "execute");
    const lastMsg = body.messages?.[body.messages.length - 1];
    const isToolReply = lastMsg?.role === "tool";
    const instruction = lastMsg?.role === "user" ? lastMsg.content : undefined;
    const schema = typeof instruction === "string" ? instruction.split("\n").at(-1) : undefined;
    const summary = schema?.includes('"required":["summary"]');
    const auxiliary = summary || schema?.includes('"required":["suggestion"]');
    const answer = auxiliary
      ? JSON.stringify(summary ? { summary: "Workspace inspected." } : { suggestion: null })
      : "Dry run stream complete.";

    if (body.stream !== true) {
      if (!auxiliary && !isToolReply && hasExecute) {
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
              message: { role: "assistant", content: answer },
              finish_reason: "stop",
            },
          ],
          usage: { prompt_tokens: 520, completion_tokens: 15, total_tokens: 535 },
        }),
      );
      return;
    }

    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
    if (!auxiliary && !isToolReply && hasExecute) {
      const argsJson = JSON.stringify({
        code: "const files = await tools.glob({ pattern: '**/*' }); return { files };",
      });
      res.write(
        `data: ${JSON.stringify({
          id: "dry-s1",
          object: "chat.completion.chunk",
          created: 0,
          model: body.model,
          choices: [
            {
              index: 0,
              delta: { role: "assistant", reasoning_content: "Planning workspace probe." },
              finish_reason: null,
            },
          ],
        })}\n\n`,
      );
      res.write(
        `data: ${JSON.stringify({
          id: "dry-s1",
          object: "chat.completion.chunk",
          created: 0,
          model: body.model,
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "call_dry_1",
                    type: "function",
                    function: { name: "execute", arguments: argsJson },
                  },
                ],
              },
              finish_reason: null,
            },
          ],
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
        choices: [
          {
            index: 0,
            delta: { role: "assistant", reasoning_content: "Summarizing final response." },
            finish_reason: null,
          },
        ],
      })}\n\n`,
    );
    res.write(
      `data: ${JSON.stringify({
        id: "dry-s2",
        object: "chat.completion.chunk",
        created: 0,
        model: body.model,
        choices: [{ index: 0, delta: { content: answer }, finish_reason: null }],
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

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  return { server, apiBase: `http://127.0.0.1:${address.port}/v1` };
}
