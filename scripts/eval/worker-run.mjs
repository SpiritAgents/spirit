import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  isBackgroundTaskTerminal,
  lookupModelKnowledge,
} from "../../packages/agent-core/dist/index.js";
import { setKeyringStoreForTests } from "../../packages/config/dist/credentials/index.js";
import { validateSpiritConfig } from "../../packages/config/dist/schema.js";
import { createServerRuntime } from "../../packages/server/dist/src/runtime-factory.js";

import { CODE_MODE_EVAL_MODELS, computeRoundCostUsd } from "./models.mjs";
import { writeEvalSandboxProfile } from "./sandbox.mjs";
import { buildMcpConfigForScenario, CODE_MODE_EVAL_SCENARIOS } from "./scenarios.mjs";

/**
 * Isolated per-cell worker invoked by scripts/eval/runner.mjs.
 * Reads API key once from env into memory and immediately deletes it from process.env
 * so no child process or shell command can ever observe it.
 */
async function main() {
  const args = parseArgs(process.argv.slice(2));
  const apiKey = process.env.AI_GATEWAY_API_KEY ?? (args.dryRun ? "dry-run-key" : "");
  delete process.env.AI_GATEWAY_API_KEY;
  delete process.env.VERCEL_AI_GATEWAY_API_KEY;
  delete process.env.OPENAI_API_KEY;

  if (!apiKey) {
    throw new Error("Missing AI_GATEWAY_API_KEY in worker environment.");
  }

  const modelSpec = CODE_MODE_EVAL_MODELS.find((m) => m.id === args.model);
  if (!modelSpec) {
    throw new Error(`Unknown model: ${args.model}`);
  }
  const scenario = CODE_MODE_EVAL_SCENARIOS.find((s) => s.id === args.scenario);
  if (!scenario) {
    throw new Error(`Unknown scenario: ${args.scenario}`);
  }

  const runDir = path.resolve(args.runDir);
  const workspaceDir = path.join(runDir, "w");
  const dataDir = path.join(runDir, "d");
  const stateDir = path.join(runDir, "s");
  const mcpStatePath = path.join(stateDir, "mcp-state.json");
  const sandboxProfilePath = path.join(stateDir, "shell.sb");
  const artifactPath = path.resolve(args.artifactPath);

  await Promise.all([
    mkdir(workspaceDir, { recursive: true }),
    mkdir(dataDir, { recursive: true }),
    mkdir(stateDir, { recursive: true }),
  ]);

  await scenario.setupWorkspace(workspaceDir, mcpStatePath);

  if (process.platform === "darwin") {
    await writeEvalSandboxProfile({
      profilePath: sandboxProfilePath,
      workspaceRoot: workspaceDir,
      evalRoot: path.resolve(args.evalRoot),
      repoRoot: path.resolve(args.repoRoot),
      spiritDataDir: dataDir,
    });
    process.env.SPIRIT_SHELL_SANDBOX_PROFILE = sandboxProfilePath;
  }

  // Keep credentials strictly in memory; never write API keys into config.json.
  const secretMap = new Map();
  setKeyringStoreForTests({
    getPassword: (_service, account) => {
      if (secretMap.has(account)) return secretMap.get(account);
      return apiKey;
    },
    setPassword: (_service, account, value) => {
      secretMap.set(account, value);
    },
    deletePassword: (_service, account) => {
      secretMap.delete(account);
    },
  });

  const knowledge = lookupModelKnowledge(modelSpec.id);
  const modelEntry = {
    name: modelSpec.id,
    ...(knowledge?.effortSemantics === "output"
      ? {
          effortSemantics: "output",
          effort: modelSpec.effort,
          ...(knowledge.supportedEfforts ? { supportedEfforts: knowledge.supportedEfforts } : {}),
          ...(knowledge.defaultEffort ? { defaultEffort: knowledge.defaultEffort } : {}),
          ...(knowledge.thinkingCapabilities
            ? { thinkingCapabilities: knowledge.thinkingCapabilities }
            : {}),
          ...(knowledge.supportsThinkingType
            ? { supportsThinkingType: knowledge.supportsThinkingType }
            : {}),
          ...(knowledge.supportsThinkingSwitch !== undefined
            ? { supportsThinkingSwitch: knowledge.supportsThinkingSwitch }
            : {}),
          ...(knowledge.thinkingSwitch ? { thinkingSwitch: knowledge.thinkingSwitch } : {}),
        }
      : {
          reasoningEffort: modelSpec.effort,
          ...(knowledge?.supportedReasoningEfforts
            ? { supportedReasoningEfforts: knowledge.supportedReasoningEfforts }
            : {}),
          ...(knowledge?.supportsThinkingType
            ? { supportsThinkingType: knowledge.supportsThinkingType }
            : {}),
        }),
    ...(knowledge?.applyPatch === true ? { applyPatch: true } : {}),
  };

  const providerConfig = args.dryRun
    ? {
        id: "eval-dry-run",
        label: "Eval Dry Run",
        apiBase: args.dryRunApiBase,
        transportKind: "openai-compatible",
        sdk: "@ai-sdk/openai-compatible",
        models: [modelEntry],
      }
    : {
        id: "vercel-ai-gateway",
        label: "Vercel AI Gateway",
        apiBase: "https://ai-gateway.vercel.sh/v1",
        transportKind: "open-responses",
        sdk: "@ai-sdk/gateway",
        options: { reasoningSummary: true },
        models: [modelEntry],
      };

  const resolvedRepoRoot = path.resolve(args.repoRoot);
  const configJson = {
    schemaVersion: 1,
    providers: [providerConfig],
    activeModel: { providerId: providerConfig.id, name: modelSpec.id },
    agents: {
      codeMode: args.mode,
      webFetch: { enabled: false },
      providerTools: { enabled: false },
      lsp: { enabled: false },
      attribution: { commit: { enabled: false }, pr: { enabled: false } },
    },
    permission: {
      read_file: {
        [`${path.join(resolvedRepoRoot, "packages")}/**`]: "deny",
        [`${path.join(resolvedRepoRoot, "apps")}/**`]: "deny",
        [`${path.join(resolvedRepoRoot, "scripts")}/**`]: "deny",
        [`${path.join(resolvedRepoRoot, ".git")}/**`]: "deny",
      },
    },
  };

  validateSpiritConfig(configJson);

  await writeFile(path.join(dataDir, "config.json"), JSON.stringify(configJson, null, 2), "utf8");
  await writeFile(
    path.join(dataDir, "mcp.json"),
    JSON.stringify(buildMcpConfigForScenario(scenario, mcpStatePath), null, 2),
    "utf8",
  );

  const startedAt = Date.now();
  let firstTokenAt = null;
  const timeline = [];
  const reasoningSegments = [];
  let pendingThinking = "";
  const activeToolStarts = new Map();
  const roundUsages = [];
  let turnCount = 0;

  const runtimeHandle = await createServerRuntime({
    sessionId: randomUUID(),
    workspaceRoot: workspaceDir,
    spiritDataDir: dataDir,
    hostKind: "cli",
    approvalLevel: "bypass-approval",
    onEvent: (event) => {
      const nowOffsetMs = Date.now() - startedAt;
      if (event.kind === "assistant-chunk" || event.kind === "update-pending-assistant-thinking") {
        if (firstTokenAt === null) firstTokenAt = nowOffsetMs;
      }
      if (event.kind === "update-pending-assistant-thinking") {
        pendingThinking = event.text;
      } else if (event.kind === "assistant-thinking-segment-finalized") {
        reasoningSegments.push({
          atMs: nowOffsetMs,
          placement: event.placement ?? "unknown",
          text: event.text,
          chars: event.text.length,
        });
        pendingThinking = "";
      } else if (event.kind === "context-usage-updated") {
        turnCount += 1;
        const costUsd = computeRoundCostUsd(modelSpec, event.usage);
        roundUsages.push({
          round: turnCount,
          atMs: nowOffsetMs,
          ...event.usage,
          costUsd,
        });
      } else if (event.kind === "tool-call-started") {
        activeToolStarts.set(event.toolCallId, nowOffsetMs);
        timeline.push({
          atMs: nowOffsetMs,
          kind: "tool-start",
          toolCallId: event.toolCallId,
          toolName: event.toolName,
        });
      } else if (event.kind === "tool-execution-finished") {
        const startMs = activeToolStarts.get(event.execution.toolCallId) ?? nowOffsetMs;
        const output = event.execution.output ?? "";
        const errorCategory = classifyToolFailure(event.execution.toolName, event.execution.failed, output);
        timeline.push({
          atMs: nowOffsetMs,
          kind: "tool-finish",
          toolCallId: event.execution.toolCallId,
          toolName: event.execution.toolName,
          durationMs: Math.max(0, nowOffsetMs - startMs),
          failed: event.execution.failed,
          ...(errorCategory ? { errorCategory } : {}),
          outputChars: output.length,
          outputPreview: output.slice(0, 400),
          ...(event.execution.toolName === "execute" &&
          typeof event.execution.request === "object" &&
          event.execution.request !== null &&
          typeof event.execution.request.code === "string"
            ? {
                codeChars: event.execution.request.code.length,
                usedDescribe: /\bdescribe\s*\(/u.test(event.execution.request.code),
                usedPromiseAll: /\bPromise\.(?:all|allSettled)\s*\(/u.test(event.execution.request.code),
              }
            : {}),
        });
      } else if (event.kind === "turn-error-retry") {
        timeline.push({
          atMs: nowOffsetMs,
          kind: "llm-retry",
          attempt: event.attempt,
          error: event.error,
        });
      }
    },
  });

  let runStatus = "completed";
  let runError = null;
  let assistantText = "";
  let toolExecutionCount = 0;

  try {
    const timeoutMs = Number(args.timeoutMs ?? 240_000);
    const deadline = Date.now() + timeoutMs;
    await runtimeHandle.runtime.startUserTurnStreaming(scenario.userPrompt);
    let turnResult;
    while (Date.now() < deadline) {
      await runtimeHandle.runtime.poll({ allowBackgroundWakeup: true });
      const completed = runtimeHandle.runtime.takeCompletedTurnResult();
      if (completed) {
        turnResult = completed;
      }
      const hasActiveBg = runtimeHandle.runtime
        .backgroundTaskRecords()
        .some((rec) => !isBackgroundTaskTerminal(rec.status));
      const hasPendingNotices = runtimeHandle.runtime.hasPendingBackgroundTaskNotifications();
      if (
        turnResult &&
        (turnResult.kind !== "completed" ||
          (!runtimeHandle.runtime.isBusy() && !hasActiveBg && !hasPendingNotices))
      ) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }

    if (!turnResult) {
      runtimeHandle.runtime.abort();
      throw new Error(`Eval run timed out after ${timeoutMs}ms`);
    }

    if (turnResult.kind === "completed") {
      assistantText = turnResult.assistantText ?? "";
      toolExecutionCount = turnResult.toolExecutions?.length ?? 0;
    } else {
      runStatus = "failed";
      runError = turnResult.error ?? `Unexpected turn outcome: ${turnResult.kind}`;
      toolExecutionCount = turnResult.toolExecutions?.length ?? 0;
    }
  } catch (error) {
    runStatus = "failed";
    runError = error instanceof Error ? error.message : String(error);
  } finally {
    if (pendingThinking.trim()) {
      reasoningSegments.push({
        atMs: Date.now() - startedAt,
        placement: "trailing-unfinalized",
        text: pendingThinking,
        chars: pendingThinking.length,
      });
    }
    await runtimeHandle.dispose().catch(() => {});
  }

  const durationMs = Date.now() - startedAt;
  const grading = await scenario.evaluate(workspaceDir, mcpStatePath);

  const totalInputTokens = roundUsages.reduce((s, r) => s + (r.inputTokens ?? 0), 0);
  const totalCachedInputTokens = roundUsages.reduce((s, r) => s + (r.cachedInputTokens ?? 0), 0);
  const totalOutputTokens = roundUsages.reduce((s, r) => s + (r.outputTokens ?? 0), 0);
  const totalReasoningTokens = roundUsages.reduce((s, r) => s + (r.reasoningTokens ?? 0), 0);
  const totalCostUsd = roundUsages.reduce((s, r) => s + (r.costUsd ?? 0), 0);

  const toolFinishes = timeline.filter((e) => e.kind === "tool-finish");
  const failedToolCalls = toolFinishes.filter((e) => e.failed);
  const syntaxErrors = failedToolCalls.filter((e) => e.errorCategory === "js-syntax").length;
  const runtimeErrors = failedToolCalls.filter((e) => e.errorCategory === "js-runtime").length;
  const editMismatchErrors = failedToolCalls.filter((e) => e.errorCategory === "edit-mismatch").length;
  const discoveryCalls = toolFinishes.filter(
    (e) => e.toolName === "tool_describe" || e.usedDescribe === true,
  ).length;
  const concurrentCodeCalls = toolFinishes.filter((e) => e.usedPromiseAll === true).length;

  const artifact = {
    cellId: `${modelSpec.id}::${args.mode}::${scenario.id}`,
    modelId: modelSpec.id,
    modelLabel: modelSpec.label,
    effort: modelSpec.effort,
    mode: args.mode,
    scenarioId: scenario.id,
    scenarioCategory: scenario.category,
    status: runStatus,
    ...(runError ? { error: runError } : {}),
    score: grading.score,
    maxScore: grading.maxScore,
    passed: grading.passed,
    checks: grading.checks,
    metrics: {
      durationMs,
      ttftMs: firstTokenAt,
      llmRounds: roundUsages.length,
      toolCalls: toolFinishes.length || toolExecutionCount,
      failedToolCalls: failedToolCalls.length,
      syntaxErrors,
      runtimeErrors,
      editMismatchErrors,
      discoveryCalls,
      concurrentCodeCalls,
      inputTokens: totalInputTokens,
      cachedInputTokens: totalCachedInputTokens,
      outputTokens: totalOutputTokens,
      reasoningTokens: totalReasoningTokens,
      reasoningSegmentsCount: reasoningSegments.length,
      reasoningChars: reasoningSegments.reduce((s, r) => s + r.chars, 0),
      costUsd: Number(totalCostUsd.toFixed(6)),
    },
    roundUsages,
    timeline,
    reasoningSegments,
    assistantText: assistantText.slice(0, 8000),
  };

  await mkdir(path.dirname(artifactPath), { recursive: true });
  await writeFile(artifactPath, JSON.stringify(artifact, null, 2), "utf8");
  process.stdout.write(`${JSON.stringify({ ok: true, cellId: artifact.cellId, score: artifact.score, passed: artifact.passed, costUsd: artifact.metrics.costUsd, durationMs })}\n`);
  process.exit(0);
}

function classifyToolFailure(toolName, failed, output) {
  if (!failed) return undefined;
  const lower = output.toLowerCase();
  if (toolName === "execute") {
    if (lower.includes("syntaxerror")) return "js-syntax";
    if (lower.includes("timeout")) return "timeout";
    if (lower.includes("out of memory")) return "oom";
    return "js-runtime";
  }
  if (lower.includes("old_text") || lower.includes("not found in") || lower.includes("patch")) {
    return "edit-mismatch";
  }
  if (lower.includes("unknown tool")) return "unknown-tool";
  return "tool-error";
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (key === "--dry-run") {
      out.dryRun = true;
      continue;
    }
    const val = argv[++i];
    if (key === "--model") out.model = val;
    else if (key === "--mode") out.mode = val;
    else if (key === "--scenario") out.scenario = val;
    else if (key === "--run-dir") out.runDir = val;
    else if (key === "--eval-root") out.evalRoot = val;
    else if (key === "--repo-root") out.repoRoot = val;
    else if (key === "--artifact-path") out.artifactPath = val;
    else if (key === "--dry-run-api-base") out.dryRunApiBase = val;
    else if (key === "--timeout-ms") out.timeoutMs = Number(val);
  }
  return out;
}

void main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exit(1);
});
