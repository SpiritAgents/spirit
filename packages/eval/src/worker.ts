import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  isBackgroundTaskTerminal,
  setLlmFetchTransportOverrideForTests,
} from "@spiritagent/agent-core";
import {
  KEYRING_SERVICE,
  providerInternalSlotAccount,
  setKeyringStoreForTests,
} from "@spiritagent/config/credentials";
import { validateSpiritConfig } from "@spiritagent/config/schema";
import { createServerRuntime } from "@spiritagent/server/runtime-factory";

import { computeRoundCostUsd, resolveEvalProvider, resolveModelSpec } from "./models.js";
import { writeEvalSandboxProfile } from "./sandbox.js";
import { buildMcpConfigForScenario, EVAL_SCENARIOS } from "./scenarios/index.js";
import type {
  EvalCellArtifact,
  EvalPrediction,
  EvalGitMetadata,
  EvalReasoningSegment,
  EvalRoundUsage,
  EvalTimelineEvent,
  EvalToolErrorCategory,
} from "./types.js";

interface WorkerArgs {
  model: string;
  scenario: string;
  runDir: string;
  evalRoot: string;
  repoRoot: string;
  artifactPath: string;
  cellId?: string;
  runIndex?: number;
  effort?: string;
  site?: string;
  enableProviderTools: boolean;
  dryRun: boolean;
  dryRunApiBase?: string;
  timeoutMs: number;
  gitCommit?: string;
  gitBranch?: string;
  gitDirty?: boolean;
}

// Remove the selected API key from the worker environment before any child process starts.
async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const resolvedRepoRoot = path.resolve(args.repoRoot);

  const modelSpec = resolveModelSpec(args.model, {
    repoRoot: resolvedRepoRoot,
    ...(args.effort !== undefined ? { effortOverride: args.effort } : {}),
  });
  const scenario = EVAL_SCENARIOS.find((s) => s.id === args.scenario);
  if (!scenario) {
    throw new Error(`Unknown scenario: ${args.scenario}`);
  }

  const apiKeyEnv = modelSpec.apiKeyEnv;
  const apiKey = process.env[apiKeyEnv] ?? (args.dryRun ? "dry-run-key" : "");
  delete process.env[apiKeyEnv];

  if (!apiKey) {
    throw new Error(`Missing ${apiKeyEnv} in worker environment.`);
  }

  if (scenario.predictionSource && !args.dryRun && modelSpec.providerId === "vercel-ai-gateway") {
    setLlmFetchTransportOverrideForTests(((
      input: Parameters<typeof fetch>[0],
      init?: RequestInit,
    ) => {
      const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
      if (url.origin !== "https://ai-gateway.vercel.sh")
        throw new Error("Unexpected Gateway endpoint");
      return fetch(input, { ...init, redirect: "error" });
    }) as typeof fetch);
  }

  const runDir = path.resolve(args.runDir);
  const workspaceDir = path.join(runDir, "w");
  const dataDir = path.join(runDir, "d");
  // Keep eval state (Seatbelt profile, MCP state, seeds) inside spiritDataDir so host
  // data-directory protections and restrictFilesystemToWorkspace both guard it.
  const stateDir = path.join(dataDir, "eval-state");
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
    ...(dreamScope !== undefined ? { dreamScope } : {}),
  });

  if (process.platform === "darwin") {
    await writeEvalSandboxProfile({
      profilePath: sandboxProfilePath,
      workspaceRoot: workspaceDir,
      evalRoot: path.resolve(args.evalRoot),
      repoRoot: resolvedRepoRoot,
      spiritDataDir: dataDir,
    });
    process.env.SPIRIT_SHELL_SANDBOX_PROFILE = sandboxProfilePath;
  }

  // Keep credentials strictly in memory; never write API keys into config.json.
  const secretMap = new Map<string, string>();
  setKeyringStoreForTests({
    getPassword: (_service, account) => secretMap.get(account) ?? apiKey,
    setPassword: (_service, account, value) => {
      secretMap.set(account, value);
    },
    deletePassword: (_service, account) => {
      secretMap.delete(account);
    },
  });

  const effectiveModelName = modelSpec.modelName ?? modelSpec.id;
  const providerId = args.dryRun ? "eval-dry-run" : modelSpec.providerId;
  const provider = args.dryRun ? undefined : resolveEvalProvider(resolvedRepoRoot, providerId);
  if (!args.dryRun && !provider) {
    throw new Error(`No built-in extension contributes provider "${providerId}".`);
  }
  const providerToolsEnabled = Boolean(args.enableProviderTools || scenario.enableProviderTools);
  const providerToolConfig = resolveProviderToolConfig(
    provider?.configProperties,
    providerId,
    providerToolsEnabled,
  );
  const effectiveProviderToolsEnabled =
    providerToolConfig.webSearchEnabled === true ||
    providerToolConfig.perplexitySearchEnabled === true
      ? true
      : providerToolsEnabled;

  const providerConfig = !provider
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
        manualModels: [{ name: effectiveModelName }],
      }
    : {
        id: providerId,
        extensionId: provider.extensionId,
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
        ...(modelSpec.effort !== undefined
          ? {
              modelPreferences: {
                [effectiveModelName]: { effort: modelSpec.effort },
              },
            }
          : {}),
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
  };

  validateSpiritConfig(configJson);

  await writeFile(path.join(dataDir, "config.json"), JSON.stringify(configJson, null, 2), "utf8");
  await writeFile(
    path.join(dataDir, "mcp.json"),
    JSON.stringify(buildMcpConfigForScenario(scenario, mcpStatePath), null, 2),
    "utf8",
  );

  const startedAt = Date.now();
  let firstTokenAt: number | null = null;
  const timeline: EvalTimelineEvent[] = [];
  const reasoningSegments: EvalReasoningSegment[] = [];
  let pendingThinking = "";
  const activeToolStarts = new Map<string, number>();
  const toolParents = new Map<string, string>();
  const roundUsages: EvalRoundUsage[] = [];
  let turnCount = 0;

  const runtimeHandle = await createServerRuntime({
    sessionId: randomUUID(),
    workspaceRoot: workspaceDir,
    spiritDataDir: dataDir,
    hostKind: isDreamCollector ? "desktop" : "cli",
    approvalLevel: "bypass-approval",
    restrictFilesystemToWorkspace: true,
    ...(isDreamCollector && dreamScope
      ? {
          sessionKind: "dream-collector" as const,
          dreamScope,
          ...(scenario.dreamSourceSession
            ? { dreamSourceSession: scenario.dreamSourceSession }
            : {}),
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
      } else if (event.kind === "context-usage-updated" && !scenario.predictionSource) {
        turnCount += 1;
        const costUsd = computeRoundCostUsd(modelSpec, event.usage);
        roundUsages.push({
          round: turnCount,
          atMs: nowOffsetMs,
          ...(event.usage.inputTokens !== undefined
            ? { inputTokens: event.usage.inputTokens }
            : {}),
          ...(event.usage.cachedInputTokens !== undefined
            ? { cachedInputTokens: event.usage.cachedInputTokens }
            : {}),
          ...(event.usage.outputTokens !== undefined
            ? { outputTokens: event.usage.outputTokens }
            : {}),
          ...(event.usage.reasoningTokens !== undefined
            ? { reasoningTokens: event.usage.reasoningTokens }
            : {}),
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
        const errorCategory = classifyToolFailure(
          event.execution.toolName,
          event.execution.failed,
          output,
        );
        const rawReq = event.execution.request;
        const req =
          typeof rawReq === "object" && rawReq !== null && !Array.isArray(rawReq)
            ? (rawReq as Record<string, unknown>)
            : undefined;
        const targetTool =
          event.execution.toolName === "tool_call" &&
          req &&
          typeof req.server === "string" &&
          typeof req.tool === "string"
            ? `${req.server}/${req.tool}`
            : undefined;
        const codeField =
          event.execution.toolName === "execute" && req && typeof req.code === "string"
            ? req.code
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
          ...(codeField !== undefined
            ? {
                codeChars: codeField.length,
                usedDescribe: /\bdescribe\s*\(/u.test(codeField),
                usedPromiseAll: /\bPromise\.(?:all|allSettled)\s*\(/u.test(codeField),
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

  let runStatus: "completed" | "failed" = "completed";
  let runError: string | undefined;
  let assistantText = "";
  let prediction: EvalPrediction | undefined;
  let cancelled = false;
  let injectedFailure = false;
  let backgroundWakeup = false;
  let sampleUsage: EvalRoundUsage | undefined;
  if (scenario.predictionSource) {
    // Measure each actual provider finish once. Context events include repeated
    // totals and omit utility calls such as manual compaction.
    const config = runtimeHandle.transportConfig;
    const chat = config.chat;
    config.chat = {
      async *streamTurn(request) {
        for await (const event of chat.streamTurn(request)) {
          if (event.type === "finish") {
            const { cacheReadTokens, ...tokens } = event.result.usage;
            const usage = {
              ...tokens,
              ...(cacheReadTokens !== undefined ? { cachedInputTokens: cacheReadTokens } : {}),
            };
            const round = {
              ...usage,
              round: ++turnCount,
              atMs: Date.now() - startedAt,
              costUsd: computeRoundCostUsd(modelSpec, usage),
            };
            roundUsages.push(round);
            if (request.purpose === "composer-prediction") sampleUsage = round;
            if (
              request.purpose === "agent" &&
              scenario.predictionSource === "failed" &&
              !event.result.assistant.toolCalls?.length
            ) {
              injectedFailure = true;
              throw new Error("Simulated interruption before the final response was committed");
            }
          }
          yield event;
        }
      },
    };
  }
  let toolExecutionCount = 0;

  try {
    const deadline = Date.now() + args.timeoutMs;
    await runtimeHandle.runtime.startUserTurnStreaming(scenario.userPrompt);
    let turnResult: ReturnType<typeof runtimeHandle.runtime.takeCompletedTurnResult>;
    while (Date.now() < deadline) {
      await runtimeHandle.runtime.poll({ allowBackgroundWakeup: true });
      if (
        scenario.predictionSource === "cancelled" &&
        runtimeHandle.runtime.pendingAssistantText().trim() &&
        runtimeHandle.runtime.isBusy()
      ) {
        assistantText = runtimeHandle.runtime.pendingAssistantText();
        runtimeHandle.runtime.abort();
        cancelled = true;
        break;
      }
      const completed = runtimeHandle.runtime.takeCompletedTurnResult();
      if (completed) {
        if (turnResult && runtimeHandle.runtime.backgroundTaskNotifications().length)
          backgroundWakeup = true;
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

    if (!turnResult && !cancelled) {
      runtimeHandle.runtime.abort();
      throw new Error(`Eval run timed out after ${args.timeoutMs}ms`);
    }

    if (turnResult?.kind === "completed") {
      assistantText = turnResult.assistantText ?? "";
      toolExecutionCount = turnResult.toolExecutions?.length ?? 0;
    } else if (turnResult && !injectedFailure) {
      runStatus = "failed";
      runError =
        "error" in turnResult && typeof turnResult.error === "string"
          ? turnResult.error
          : `Unexpected turn outcome: ${turnResult.kind}`;
      toolExecutionCount = turnResult.toolExecutions?.length ?? 0;
    }
    const source = scenario.predictionSource;
    if (source && runStatus === "completed") {
      // The worker drives the runtime directly, outside the session scheduler
      // that captures the parent route at the end of a turn.
      const route = runtimeHandle.captureRequestSource();
      if (source === "compacted") {
        await runtimeHandle.runtime.runForegroundCompaction();
        if (route) {
          route.start = 0;
          route.end = runtimeHandle.runtime.history().length;
        }
      }
      if (
        (source === "background" && !backgroundWakeup) ||
        (source === "cancelled" && !cancelled) ||
        (source === "failed" && !injectedFailure)
      )
        throw new Error("The requested terminal condition did not occur");
      const before = JSON.stringify(runtimeHandle.runtime.history());
      const start = Date.now();
      const result = await runtimeHandle.predictComposerMessage(
        AbortSignal.timeout(30_000),
        source === "completed" || source === "background",
        route,
      );
      prediction = {
        source,
        outcome: result.outcome,
        suggestion: result.suggestion,
        durationMs: Date.now() - start,
        ...(sampleUsage ? { usage: sampleUsage } : {}),
      };
      if (JSON.stringify(runtimeHandle.runtime.history()) !== before)
        throw new Error("Prediction mutated the source history");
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
    ...(dreamScope !== undefined ? { dreamScope } : {}),
    timeline,
    assistantText,
    ...(prediction ? { prediction } : {}),
    runStatus,
  });

  const totalInputTokens = roundUsages.reduce((s, r) => s + (r.inputTokens ?? 0), 0);
  const totalCachedInputTokens = roundUsages.reduce((s, r) => s + (r.cachedInputTokens ?? 0), 0);
  const totalOutputTokens = roundUsages.reduce((s, r) => s + (r.outputTokens ?? 0), 0);
  const totalReasoningTokens = roundUsages.reduce((s, r) => s + (r.reasoningTokens ?? 0), 0);
  const totalCostUsd = roundUsages.reduce((s, r) => s + (r.costUsd ?? 0), 0);

  const toolFinishes = timeline.filter((e) => e.kind === "tool-finish");
  const executeFinishes = toolFinishes.filter((e) => !e.isInnerCall && e.toolName === "execute");
  const innerToolFinishes = toolFinishes.filter((e) => e.isInnerCall);
  const nonExecuteDirectFinishes = toolFinishes.filter(
    (e) => !e.isInnerCall && e.toolName !== "execute",
  );
  const failedToolCalls = toolFinishes.filter((e) => e.failed);
  const failedExecuteCalls = executeFinishes.filter((e) => e.failed).length;
  const failedInnerToolCalls = innerToolFinishes.filter((e) => e.failed).length;
  const syntaxErrors = failedToolCalls.filter((e) => e.errorCategory === "js-syntax").length;
  const runtimeErrors = failedToolCalls.filter((e) => e.errorCategory === "js-runtime").length;
  const editMismatchErrors = failedToolCalls.filter(
    (e) => e.errorCategory === "edit-mismatch",
  ).length;
  const discoveryCalls = executeFinishes.filter((e) => e.usedDescribe === true).length;
  const concurrentCodeCalls = executeFinishes.filter((e) => e.usedPromiseAll === true).length;
  const toolCallsCount =
    innerToolFinishes.length + nonExecuteDirectFinishes.length ||
    (toolFinishes.length === 0 ? toolExecutionCount : 0);

  const git: EvalGitMetadata | undefined =
    args.gitCommit || args.gitBranch || args.gitDirty !== undefined
      ? {
          ...(args.gitCommit ? { commit: args.gitCommit } : {}),
          ...(args.gitBranch ? { branch: args.gitBranch } : {}),
          ...(args.gitDirty !== undefined ? { dirty: args.gitDirty } : {}),
        }
      : undefined;

  const cellId = args.cellId ?? `${modelSpec.id}::${scenario.id}`;

  const artifact: EvalCellArtifact = {
    cellId,
    ...(args.runIndex !== undefined ? { runIndex: args.runIndex } : {}),
    modelId: modelSpec.id,
    modelName: effectiveModelName,
    modelLabel: modelSpec.label,
    providerId: providerConfig.id,
    providerToolsEnabled: effectiveProviderToolsEnabled,
    effort: modelSpec.effort ?? null,
    scenarioId: scenario.id,
    scenarioCategory: scenario.category,
    status: runStatus,
    ...(runError !== undefined ? { error: runError } : {}),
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
    ...(prediction ? { prediction } : {}),
    assistantText: assistantText.slice(0, 8000),
    ...(git !== undefined ? { git } : {}),
  };

  await mkdir(path.dirname(artifactPath), { recursive: true });
  const serialized = JSON.stringify(artifact, null, 2);
  if (!args.dryRun && serialized.includes(apiKey))
    throw new Error("Unsafe evaluation artifact withheld.");
  await writeFile(artifactPath, serialized, "utf8");
  process.stdout.write(
    `${JSON.stringify({ ok: true, cellId: artifact.cellId, score: artifact.score, passed: artifact.passed, costUsd: artifact.metrics.costUsd, durationMs })}\n`,
  );
  process.exit(0);
}

/**
 * Resolve manifest-declared search/provider tool flags without branching on specific provider IDs.
 * Always honor `providerToolsEnabled` explicitly so manifest defaults (such as Perplexity search)
 * never turn external search on during isolated default-matrix runs.
 */
function resolveProviderToolConfig(
  properties: Record<string, unknown> | undefined,
  providerId: string,
  providerToolsEnabled: boolean,
): Record<string, boolean> {
  if (!properties || typeof properties !== "object") {
    return {};
  }
  const config: Record<string, boolean> = {};
  if (Object.hasOwn(properties, "perplexitySearchEnabled")) {
    config.perplexitySearchEnabled = providerToolsEnabled;
  }
  if (Object.hasOwn(properties, "webSearchEnabled")) {
    // Upstream @ai-sdk/xai Responses API rejects local function tools unless webSearchEnabled is true.
    config.webSearchEnabled = providerId === "xai" ? true : providerToolsEnabled;
  }
  return config;
}

function classifyToolFailure(
  toolName: string,
  failed: boolean,
  output: string,
): EvalToolErrorCategory | undefined {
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

function parseArgs(argv: string[]): WorkerArgs {
  const out: Partial<WorkerArgs> = {
    dryRun: false,
    enableProviderTools: false,
    timeoutMs: 240_000,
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
    if (key === "--git-dirty") {
      out.gitDirty = true;
      continue;
    }
    const val = argv[++i];
    if (val === undefined) {
      throw new Error(`Missing value for flag: ${String(key)}`);
    }
    if (key === "--model") out.model = val;
    else if (key === "--scenario") out.scenario = val;
    else if (key === "--effort") out.effort = val;
    else if (key === "--site") out.site = val;
    else if (key === "--run-dir") out.runDir = val;
    else if (key === "--eval-root") out.evalRoot = val;
    else if (key === "--repo-root") out.repoRoot = val;
    else if (key === "--artifact-path") out.artifactPath = val;
    else if (key === "--cell-id") out.cellId = val;
    else if (key === "--run-index") out.runIndex = Number(val);
    else if (key === "--dry-run-api-base") out.dryRunApiBase = val;
    else if (key === "--timeout-ms") out.timeoutMs = Number(val);
    else if (key === "--git-commit") out.gitCommit = val;
    else if (key === "--git-branch") out.gitBranch = val;
  }

  if (
    !out.model ||
    !out.scenario ||
    !out.runDir ||
    !out.evalRoot ||
    !out.repoRoot ||
    !out.artifactPath
  ) {
    throw new Error("Worker missing required arguments.");
  }

  return out as WorkerArgs;
}

void main().catch((error) => {
  process.stderr.write(
    `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
  );
  process.exit(1);
});
