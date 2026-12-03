import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { isBackgroundTaskTerminal } from "../../packages/agent-core/dist/index.js";
import {
  KEYRING_SERVICE,
  providerInternalSlotAccount,
  setKeyringStoreForTests,
} from "../../packages/config/dist/credentials/index.js";
import { validateSpiritConfig } from "../../packages/config/dist/schema.js";
import { createServerRuntime } from "../../packages/server/dist/src/runtime-factory.js";

import { CODE_MODE_EVAL_MODELS, computeRoundCostUsd } from "./models.mjs";
import { writeEvalSandboxProfile } from "./sandbox.mjs";
import { buildMcpConfigForScenario, CODE_MODE_EVAL_SCENARIOS } from "./scenarios.mjs";

const SCRUBBED_API_KEY_ENV_VARS = [
  "AI_GATEWAY_API_KEY",
  "VERCEL_AI_GATEWAY_API_KEY",
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "DEEPSEEK_API_KEY",
  "MOONSHOT_API_KEY",
  "KIMI_CODE_API_KEY",
  "STEPFUN_API_KEY",
  "Z_AI_API_KEY",
  "ZHIPU_API_KEY",
];

/**
 * Isolated per-cell worker invoked by scripts/eval/runner.mjs.
 * Reads API key once from env into memory and immediately deletes all provider keys from process.env
 * so no child process or shell command can ever observe them.
 */
async function main() {
  const args = parseArgs(process.argv.slice(2));

  const modelSpec = CODE_MODE_EVAL_MODELS.find((m) => m.id === args.model);
  if (!modelSpec) {
    throw new Error(`Unknown model: ${args.model}`);
  }
  const scenario = CODE_MODE_EVAL_SCENARIOS.find((s) => s.id === args.scenario);
  if (!scenario) {
    throw new Error(`Unknown scenario: ${args.scenario}`);
  }

  const apiKeyEnv = modelSpec.apiKeyEnv ?? "AI_GATEWAY_API_KEY";
  const apiKey = process.env[apiKeyEnv] ?? (args.dryRun ? "dry-run-key" : "");
  for (const keyName of SCRUBBED_API_KEY_ENV_VARS) {
    delete process.env[keyName];
  }
  delete process.env[apiKeyEnv];

  if (!apiKey) {
    throw new Error(`Missing ${apiKeyEnv} in worker environment.`);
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

  const isDreamCollector = scenario.sessionKind === "dream-collector";
  const dreamScope = isDreamCollector
    ? { workspaceRoot: workspaceDir, gitBranch: scenario.dreamBranch ?? "main" }
    : undefined;

  await scenario.setupWorkspace(workspaceDir, mcpStatePath, {
    dataDir,
    stateDir,
    dreamScope,
  });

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

  const effectiveModelName = modelSpec.modelName ?? modelSpec.id;
  const providerId = args.dryRun ? "eval-dry-run" : (modelSpec.presetId ?? "vercel-ai-gateway");
  const resolvedRepoRoot = path.resolve(args.repoRoot);
  const providerToolsEnabled = Boolean(args.enableProviderTools || scenario.enableProviderTools);
  const providerToolConfig = args.dryRun
    ? {}
    : await resolveProviderToolConfig(resolvedRepoRoot, providerId, providerToolsEnabled);
  const effectiveProviderToolsEnabled =
    providerToolConfig.webSearchEnabled === true ||
    providerToolConfig.perplexitySearchEnabled === true
      ? true
      : providerToolsEnabled;
  const modelEntry = {
    name: effectiveModelName,
    ...(modelSpec.effort !== undefined && !args.dryRun ? { effort: modelSpec.effort } : {}),
  };
  const providerConfig = args.dryRun
    ? {
        id: providerId,
        extensionId: "built-in/custom",
        provider: "custom",
        label: "Eval Dry Run",
        config: {
          protocol: "chat-completions",
          baseUrl: args.dryRunApiBase ?? "http://127.0.0.1:1/v1",
        },
        credentials: {
          apiKey: {
            keyring: {
              service: KEYRING_SERVICE,
              account: providerInternalSlotAccount(providerId, "apiKey"),
            },
          },
        },
        models: [modelEntry],
      }
    : {
        id: providerId,
        extensionId: `built-in/${providerId}`,
        provider: providerId,
        config: {
          ...(args.site ? { site: args.site } : {}),
          ...providerToolConfig,
        },
        credentials: {
          apiKey: {
            keyring: {
              service: KEYRING_SERVICE,
              account: providerInternalSlotAccount(providerId, "apiKey"),
            },
          },
        },
        models: [modelEntry],
      };

  const configJson = {
    schemaVersion: 1,
    providers: [providerConfig],
    activeModel: { providerId: providerConfig.id, name: effectiveModelName },
    agents: {
      webFetch: { enabled: false },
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
  const toolParents = new Map();
  const roundUsages = [];
  let turnCount = 0;

  const runtimeHandle = await createServerRuntime({
    sessionId: randomUUID(),
    workspaceRoot: workspaceDir,
    spiritDataDir: dataDir,
    hostKind: isDreamCollector ? "desktop" : "cli",
    approvalLevel: "bypass-approval",
    ...(isDreamCollector
      ? {
          sessionKind: "dream-collector",
          dreamScope,
          ...(scenario.dreamSourceSession ? { dreamSourceSession: scenario.dreamSourceSession } : {}),
        }
      : {}),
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
        if (event.parentToolCallId) {
          toolParents.set(event.toolCallId, event.parentToolCallId);
        }
        timeline.push({
          atMs: nowOffsetMs,
          kind: "tool-start",
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          isInnerCall: Boolean(event.parentToolCallId),
          ...(event.parentToolCallId ? { parentToolCallId: event.parentToolCallId } : {}),
        });
      } else if (event.kind === "tool-execution-finished") {
        const startMs = activeToolStarts.get(event.execution.toolCallId) ?? nowOffsetMs;
        const parentToolCallId = toolParents.get(event.execution.toolCallId);
        const output = event.execution.output ?? "";
        const errorCategory = classifyToolFailure(event.execution.toolName, event.execution.failed, output);
        const req = event.execution.request;
        const targetTool =
          event.execution.toolName === "tool_call" &&
          typeof req === "object" &&
          req !== null &&
          typeof req.server === "string" &&
          typeof req.tool === "string"
            ? `${req.server}/${req.tool}`
            : undefined;
        timeline.push({
          atMs: nowOffsetMs,
          kind: "tool-finish",
          toolCallId: event.execution.toolCallId,
          toolName: event.execution.toolName,
          isInnerCall: Boolean(parentToolCallId),
          ...(parentToolCallId ? { parentToolCallId } : {}),
          ...(targetTool ? { targetTool } : {}),
          durationMs: Math.max(0, nowOffsetMs - startMs),
          failed: event.execution.failed,
          ...(errorCategory ? { errorCategory } : {}),
          outputChars: output.length,
          outputPreview: output.slice(0, 400),
          ...(event.execution.toolName === "execute" &&
          typeof req === "object" &&
          req !== null &&
          typeof req.code === "string"
            ? {
                codeChars: req.code.length,
                usedDescribe: /\bdescribe\s*\(/u.test(req.code),
                usedPromiseAll: /\bPromise\.(?:all|allSettled)\s*\(/u.test(req.code),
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
  const grading = await scenario.evaluate(workspaceDir, mcpStatePath, {
    dataDir,
    stateDir,
    dreamScope,
    timeline,
    assistantText,
    runStatus,
  });

  const totalInputTokens = roundUsages.reduce((s, r) => s + (r.inputTokens ?? 0), 0);
  const totalCachedInputTokens = roundUsages.reduce((s, r) => s + (r.cachedInputTokens ?? 0), 0);
  const totalOutputTokens = roundUsages.reduce((s, r) => s + (r.outputTokens ?? 0), 0);
  const totalReasoningTokens = roundUsages.reduce((s, r) => s + (r.reasoningTokens ?? 0), 0);
  const totalCostUsd = roundUsages.reduce((s, r) => s + (r.costUsd ?? 0), 0);

  const toolFinishes = timeline.filter((e) => e.kind === "tool-finish");
  const executeFinishes = toolFinishes.filter((e) => !e.isInnerCall && e.toolName === "execute");
  const innerToolFinishes = toolFinishes.filter((e) => e.isInnerCall === true);
  const nonExecuteTopLevelFinishes = toolFinishes.filter((e) => !e.isInnerCall && e.toolName !== "execute");
  const failedToolCalls = toolFinishes.filter((e) => e.failed);
  const failedExecuteCalls = executeFinishes.filter((e) => e.failed).length;
  const failedInnerToolCalls = innerToolFinishes.filter((e) => e.failed).length;
  const syntaxErrors = failedToolCalls.filter((e) => e.errorCategory === "js-syntax").length;
  const runtimeErrors = failedToolCalls.filter((e) => e.errorCategory === "js-runtime").length;
  const editMismatchErrors = failedToolCalls.filter((e) => e.errorCategory === "edit-mismatch").length;
  const discoveryCalls = executeFinishes.filter((e) => e.usedDescribe === true).length;
  const concurrentCodeCalls = executeFinishes.filter((e) => e.usedPromiseAll === true).length;
  const toolCallsCount =
    innerToolFinishes.length + nonExecuteTopLevelFinishes.length ||
    (toolFinishes.length === 0 ? toolExecutionCount : 0);

  const artifact = {
    cellId: `${modelSpec.id}::${scenario.id}`,
    modelId: modelSpec.id,
    modelName: effectiveModelName,
    modelLabel: modelSpec.label,
    providerId: providerConfig.id,
    providerToolsEnabled: effectiveProviderToolsEnabled,
    effort: modelSpec.effort ?? null,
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
      executeCalls: executeFinishes.length,
      innerToolCalls: innerToolFinishes.length,
      toolCalls: toolCallsCount,
      failedToolCalls: failedToolCalls.length,
      failedExecuteCalls,
      failedInnerToolCalls,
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

async function resolveProviderToolConfig(repoRoot, providerId, providerToolsEnabled) {
  const manifestPath = path.join(
    repoRoot,
    "extensions",
    "providers",
    providerId,
    "spirit-extension.json",
  );
  let manifest;
  try {
    manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  } catch {
    return {};
  }
  const providers = manifest?.manifest?.contributes?.providers;
  const entry = Array.isArray(providers)
    ? providers.find((item) => item?.id === providerId)
    : undefined;
  const properties = entry?.configSchema?.properties;
  if (!properties || typeof properties !== "object") {
    return {};
  }
  const config = {};
  if (Object.hasOwn(properties, "perplexitySearchEnabled")) {
    config.perplexitySearchEnabled = providerToolsEnabled;
  }
  if (Object.hasOwn(properties, "webSearchEnabled")) {
    // @ai-sdk/xai Responses API rejects local function tools unless webSearchEnabled is true.
    config.webSearchEnabled = providerId === "xai" ? true : providerToolsEnabled;
  }
  return config;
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
  const out = {
    dryRun: false,
    enableProviderTools: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (key === "--dry-run") {
      out.dryRun = true;
      continue;
    }
    if (key === "--enable-provider-tools") {
      out.enableProviderTools = true;
      continue;
    }
    const val = argv[++i];
    if (key === "--model") out.model = val;
    else if (key === "--scenario") out.scenario = val;
    else if (key === "--site") out.site = val;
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
