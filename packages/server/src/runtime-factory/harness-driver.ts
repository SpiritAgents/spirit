import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  createToolExecutionTextOutput,
  normalizeStoredLlmMessage,
  resolveDescribedApprovalGate,
} from "@spiritagent/agent-core";
import type {
  HarnessContext,
  HarnessDriver,
  JsonObject,
  JsonValue,
  LlmMessage,
  ToolApprovalPrompt,
  ToolExecutionHostUi,
} from "@spiritagent/agent-core";
import type { HostToolExecutorProxy } from "@spiritagent/agent-core/host-bridge";
import { sessionBlobsDir } from "@spiritagent/config/data-paths";
import {
  resolveEffectiveKnobs,
  type HarnessOperation,
  type HarnessTool,
  type HarnessTurnResult,
  type ProviderUsage,
  type EffectiveModelKnobs,
} from "@spiritagent/provider";
import { readHistoryMedia, type SessionUsage } from "@spiritagent/sessions/store/session-store";
import { computeInstanceConfigHash } from "@spiritagent/provider-host";
import { inferMimeType, type DaemonProviderRuntime } from "../provider-runtime.js";
import type { ExtensionProviderSessionBinding } from "./provider-binding.js";
import type { HostFileChangeObserver } from "@spiritagent/workspace/file-rewind";
import {
  createSessionTodoStore,
  SESSION_TODO_MAX_ITEMS,
} from "@spiritagent/sessions/store/todo-store";
import { applyHarnessEdits, createHarnessFileChanges } from "./harness-file-changes.js";
import { createHarnessMcp } from "./harness-mcp.js";
import { updateUsage } from "./usage.js";

import type { NodeHostToolService } from "@spiritagent/tools";
type ApprovalService = Pick<
  NodeHostToolService,
  "authorize" | "describeApproval" | "rememberApproval"
>;
interface DriverOptions {
  diagnostics?: import("../stream-diagnostics.js").StreamDiagnostics;
  recordUsage(entry: SessionUsage): void;
  fileChangeObserver?: HostFileChangeObserver;
  onTitle?(title?: string): void;
  service: ApprovalService;
  sessionId: string;
  workspaceRoot: string;
  spiritDataDir: string;
  binding: ExtensionProviderSessionBinding;
  providerRuntime: DaemonProviderRuntime;
  toolExecutor: HostToolExecutorProxy;
  resolveSystemPrompt(): string;
  lifetime: AbortSignal;
  getLatestInputTokens(): number | undefined;
}

/** Never transport hidden reasoning, native continuity data or live tool protocol frames. */
function renderMessage(message: LlmMessage) {
  const content = message.content
    .filter((part) => part.type !== "reasoning")
    .map((part) => {
      // Keep text provenance and attachment storage paths local to Spirit.
      if (part.type === "text") return { type: "text", text: part.text };
      if (part.type === "provider-tool") return part;
      return { type: part.type };
    });
  if (!content.length && !message.toolCalls?.length && !message.toolCallId) return "";
  return JSON.stringify({
    role: message.role,
    content,
    toolCalls: message.toolCalls,
    toolCallId: message.toolCallId,
    failed: message.providerState?.harnessActivity ? message.providerState.failed : undefined,
  });
}

function renderHarnessHistory(messages: readonly LlmMessage[]) {
  return messages.map(renderMessage).filter(Boolean).join("\n");
}

/** Keep the running hash across turns. Snapshots share text strings but detect
 * in-place edits, truncation and restored archives before reusing the digest. */
class HistoryPrefix {
  private digest = createHash("sha256");
  private readonly messages: LlmMessage[] = [];

  reset() {
    this.digest = createHash("sha256");
    this.messages.length = 0;
  }

  validate(history: readonly LlmMessage[], end: number) {
    if (
      this.messages.length > end ||
      !this.messages.every((entry, i) => isDeepStrictEqual(entry, history[i]))
    ) {
      this.reset();
    }
    return this.extend(history, end);
  }

  extend(history: readonly LlmMessage[], end = history.length, renderedSuffix?: string) {
    for (let i = this.messages.length; i < end; i++) {
      const entry = history[i]!;
      this.messages.push(normalizeStoredLlmMessage(entry));
      if (renderedSuffix !== undefined) continue;
      const line = renderMessage(entry);
      if (line) this.digest.update(line).update("\n");
    }
    if (renderedSuffix) this.digest.update(renderedSuffix).update("\n");
    return this.digest.copy().digest("hex");
  }
}

function toolRequest(op: Exclude<HarnessOperation, { kind: "external" }>) {
  switch (op.kind) {
    case "edit_file":
      return {
        name: op.kind,
        path: op.path,
        old_text: op.original ?? "",
        new_text: op.modified ?? "",
      };
    case "create_file":
      return { name: op.kind, path: op.path, content: op.modified ?? "" };
    case "read_file":
      return {
        name: op.kind,
        path: op.path,
        ...(op.offset !== undefined ? { offset: op.offset } : {}),
        ...(op.limit !== undefined ? { limit: op.limit } : {}),
      };
    case "delete_file":
    case "ls":
      return { name: op.kind, path: op.path };
    case "shell":
      return { name: op.kind, command: op.command, reason: op.reason?.trim() ?? "" };
    case "web_fetch":
      return { name: op.kind, url: op.url };
  }
}

function describe(tool: HarnessTool, id: string) {
  const request: JsonObject =
    tool.operation.kind === "external"
      ? { name: "external", title: tool.operation.title, method: tool.name }
      : { ...toolRequest(tool.operation) };
  if (tool.operation.kind === "shell") {
    if (!tool.operation.reason?.trim()) delete request.reason;
    request.cwd = tool.operation.cwd;
  }
  if (tool.operation.kind === "read_file" && tool.operation.rangeLabel)
    request.rangeLabel = tool.operation.rangeLabel;
  if (tool.input !== undefined) request.input = tool.input;
  return { toolCallId: id, toolName: tool.operation.kind, request };
}

const MAX_EDIT_PREVIEW_BYTES = 2 * 1024 * 1024;

async function applyEditPreview(
  filePath: string,
  edits: ReadonlyArray<{ original: string; modified: string }>,
  cwd: string,
  signal: AbortSignal,
): Promise<{ original: string; modified: string } | undefined> {
  if (signal.aborted) return undefined;
  const resolved = path.resolve(cwd, filePath);
  let original: string;
  try {
    const info = await stat(resolved);
    if (!info.isFile() || info.size > MAX_EDIT_PREVIEW_BYTES) return undefined;
    const buffer = await readFile(resolved, { signal });
    if (buffer.byteLength > MAX_EDIT_PREVIEW_BYTES || buffer.includes(0)) return undefined;
    original = buffer.toString("utf8");
  } catch {
    return undefined;
  }
  const modified = applyHarnessEdits(original, edits);
  return modified === undefined ? undefined : { original, modified };
}

async function preview(
  op: HarnessOperation,
  prompt: ToolApprovalPrompt,
  cwd: string,
  signal: AbortSignal,
): Promise<ToolApprovalPrompt> {
  if (op.kind === "shell" && prompt.request?.kind === "shell") {
    return {
      ...prompt,
      request: {
        ...prompt.request,
        terminal: op.terminal ?? prompt.request.terminal,
        reason: op.reason?.trim() ?? "",
      },
    };
  }
  if (
    (op.kind === "edit_file" || op.kind === "create_file" || op.kind === "delete_file") &&
    (prompt.request?.kind === "edit_file" ||
      prompt.request?.kind === "create_file" ||
      prompt.request?.kind === "delete_file")
  ) {
    if (op.kind === "delete_file" && op.original === undefined) return prompt;
    const { fileDiffPreview: _localPreview, ...baseRequest } = prompt.request;
    const request =
      op.kind === "edit_file" &&
      baseRequest.kind === "edit_file" &&
      op.edits?.length &&
      op.original === undefined &&
      op.modified === undefined
        ? {
            ...baseRequest,
            oldChars: op.edits.reduce((sum, edit) => sum + [...edit.original].length, 0),
            newChars: op.edits.reduce((sum, edit) => sum + [...edit.modified].length, 0),
          }
        : baseRequest;
    let original = op.original ?? (op.kind === "create_file" ? "" : undefined);
    let modified = op.modified ?? (op.kind === "delete_file" ? "" : undefined);
    if (
      (original === undefined || modified === undefined) &&
      op.kind === "edit_file" &&
      op.edits?.length
    ) {
      const applied = await applyEditPreview(op.path, op.edits, cwd, signal);
      if (applied) {
        original = applied.original;
        modified = applied.modified;
      }
    }
    if (
      original === undefined ||
      modified === undefined ||
      Buffer.byteLength(original, "utf8") > MAX_EDIT_PREVIEW_BYTES ||
      Buffer.byteLength(modified, "utf8") > MAX_EDIT_PREVIEW_BYTES
    )
      return { ...prompt, request };
    return {
      ...prompt,
      request: {
        ...request,
        fileDiffPreview: {
          path: op.path,
          original,
          modified,
          operation:
            op.kind === "delete_file" ? "delete" : op.kind === "create_file" ? "create" : "update",
        },
      },
    };
  }
  return prompt;
}

function outputText(value: JsonValue | undefined) {
  if (typeof value === "string") return value;
  return value === undefined ? "" : JSON.stringify(value);
}

type NativePostHook = (output: string, failed: boolean, durationMs: number) => Promise<void>;

async function authorizeHarnessTool(
  ctx: HarnessContext<JsonValue>,
  executor: ApprovalService,
  tool: HarnessTool,
  id: string,
  cwd: string,
  presentation?: ToolExecutionHostUi["providerTool"],
): Promise<NativePostHook | "deny" | "cancelled"> {
  if (ctx.signal.aborted) return "cancelled";
  const op = tool.operation;
  const call = describe(tool, id);
  const hookCall = { id, name: call.toolName, argumentsJson: JSON.stringify(call.request) };
  const preGate = await ctx.preToolUse(hookCall, call.request);
  if (ctx.signal.aborted) return "cancelled";
  if (preGate.kind === "denied") return "deny";
  // Terminal updates may carry different metadata. Keep the input that passed the gate.
  const post: NativePostHook = (output, failed, durationMs) =>
    ctx.postToolUse(hookCall, preGate, createToolExecutionTextOutput(output), durationMs, failed);
  // Unclassified operations and elevation must never inherit an ordinary shell grant.
  if (op.kind === "external") {
    const reason =
      preGate.kind === "needs-approval" && preGate.prompt.kind === "hook"
        ? preGate.prompt.message
        : undefined;
    const message = [reason, op.title, outputText(tool.input)].filter(Boolean).join("\n");
    // Text-only clients need the full prompt. Rich clients render the warning
    // separately from the operation title and structured arguments.
    const reply = await ctx.approve({
      ...call,
      ...(presentation ? { hostUi: { providerTool: presentation } } : {}),
      request: reason ? { ...call.request, hookMessage: reason } : call.request,
      prompt: { kind: "hook", message },
    });
    if (ctx.signal.aborted) return "cancelled";
    return reply.kind === "allow" ? post : "deny";
  }
  const request = toolRequest(op);
  const decision = await executor.authorize(request);
  if (decision.kind === "need-questions") return "deny";
  const gate = await resolveDescribedApprovalGate(
    { describeApproval: () => executor.describeApproval(request) },
    preGate,
    decision,
  );
  if (gate?.kind === "denied") return "deny";
  const restricted =
    op.kind === "shell" && (op.unsandboxed || path.resolve(cwd, op.cwd) !== path.resolve(cwd));
  if (ctx.signal.aborted) return "cancelled";
  const rememberTarget = restricted ? undefined : gate?.gate.rememberTarget;
  let prompt: ToolApprovalPrompt;
  if (restricted && op.kind === "shell") {
    prompt = {
      ...(gate?.gate.prompt ?? { kind: "tool" as const }),
      request: {
        kind: "shell",
        command: op.command,
        terminal: op.terminal ?? "Shell",
        reason: op.unsandboxed ? "Outside sandbox · " + op.cwd : op.cwd,
      },
    };
  } else if (gate) {
    prompt = await preview(op, gate.gate.prompt, cwd, ctx.signal);
    if (ctx.signal.aborted) return "cancelled";
  } else {
    return post;
  }
  const reply = await ctx.approve({
    ...call,
    prompt,
    ...(rememberTarget ? { rememberTarget } : {}),
  });
  if (ctx.signal.aborted) return "cancelled";
  if (reply.kind !== "allow") return "deny";
  if (reply.remember && rememberTarget)
    await executor.rememberApproval(rememberTarget, reply.remember);
  return ctx.signal.aborted ? "cancelled" : post;
}

const hash = (value: string) => createHash("sha256").update(value).digest("hex");

/** Consume the private cursor before dispatch. A crash or uncertain delivery must rebuild,
 * never blindly resume a native transcript which may have advanced past this thread. */
async function takeCursor(
  file: string,
  history: readonly LlmMessage[],
  prefix: HistoryPrefix,
  instructions: string,
  effort: EffectiveModelKnobs["effort"],
) {
  let content: string;
  try {
    content = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  await unlink(file);
  let data: unknown;
  try {
    data = JSON.parse(content);
  } catch {
    return;
  }
  if (
    !data ||
    typeof data !== "object" ||
    !("marker" in data) ||
    typeof data.marker !== "string" ||
    !("sessionId" in data) ||
    typeof data.sessionId !== "string" ||
    !("instructions" in data) ||
    data.instructions !== instructions ||
    // Omitting an override cannot reset a stateful agent. Only resume a known default.
    (effort === undefined && (!("effort" in data) || data.effort !== null)) ||
    !("prefix" in data)
  )
    return;
  const index = history.findIndex((msg) => msg.providerState?.harnessCheckpoint === data.marker);
  if (
    index < 0 ||
    renderMessage(history[index]!) ||
    prefix.validate(history, index) !== data.prefix
  )
    return;
  return { sessionId: data.sessionId, delta: renderHarnessHistory(history.slice(index + 1)) };
}

export function createHarnessDriver(options: DriverOptions): HarnessDriver<JsonValue> {
  const { sessionId, workspaceRoot, spiritDataDir, providerRuntime, toolExecutor, binding } =
    options;
  const instance = binding.config.providers.find((p) => p.id === binding.instanceId);
  if (!instance) throw new Error("Missing harness provider instance.");
  const key = hash(
    JSON.stringify([workspaceRoot, instance.id, computeInstanceConfigHash(instance)]),
  );
  const file = path.join(sessionBlobsDir(spiritDataDir, sessionId), "harness", key + ".json");
  const prefix = new HistoryPrefix();
  return async (ctx) => {
    const { signal, history, emit } = ctx;
    signal.throwIfAborted();
    const current = ctx.continuation ? undefined : history.at(-1);
    if (!ctx.continuation && current?.role !== "user")
      throw new Error("Expected a user message for the harness turn.");
    const prior = history.slice(0, current ? -1 : history.length);
    let prompt = current
      ? current.content
          .map((part) =>
            part.type === "text"
              ? part.text
              : part.type === "image" || part.type === "audio"
                ? ""
                : JSON.stringify(part),
          )
          .filter(Boolean)
          .join("\n")
      : "Continue the previous response.";
    const images: string[] = [];
    const audio: string[] = [];
    for (const part of current?.content ?? []) {
      if (part.type !== "image" && part.type !== "audio") continue;
      const mime = inferMimeType(part.path);
      if (!mime.startsWith(part.type + "/"))
        throw new Error("Unsupported " + part.type + " attachment.");
      try {
        const bytes = await readHistoryMedia(spiritDataDir, part.path, signal);
        (part.type === "image" ? images : audio).push(
          `data:${mime};base64,${bytes.toString("base64")}`,
        );
      } catch {
        signal.throwIfAborted();
        prompt += `\n[${part.type} unavailable: historical attachment missing or damaged]`;
      }
    }
    const changes = createHarnessFileChanges(workspaceRoot, options.fileChangeObserver);
    const bridge = await createHarnessMcp({
      toolExecutor,
      signal,
      emit,
      preToolUse: ctx.preToolUse,
      postToolUse: ctx.postToolUse,
      approve: ctx.approve,
    });
    const calls = new Map<string, string>();
    const authorized = new Map<string, { post: NativePostHook; startedAt: number }>();
    let postHooks = Promise.resolve();
    let postError: unknown;
    const provisional = new Map<string, ReturnType<typeof ctx.deferToolStart>>();
    const idFor = (tool: HarnessTool) => {
      let id = calls.get(tool.id);
      if (!id) {
        id = randomUUID();
        calls.set(tool.id, id);
      }
      return id;
    };
    const describeEvent = (
      tool: HarnessTool,
      providerTool?: ToolExecutionHostUi["providerTool"],
    ) => ({
      ...describe(tool, idFor(tool)),
      ...(providerTool ? { hostUi: { providerTool } } : {}),
    });
    const classify = (tool: HarnessTool, presentation?: ToolExecutionHostUi["providerTool"]) => {
      const bridged = bridge.handles(tool);
      const resolve = provisional.get(tool.id);
      if (resolve) {
        provisional.delete(tool.id);
        resolve(
          bridged ? undefined : { kind: "tool-call-started", ...describeEvent(tool, presentation) },
        );
      }
      return bridged;
    };
    let thought = "";
    // Native requests can overlap. Preserve arrival order across asynchronous
    // hooks and let the next decision observe any rule saved by the previous one.
    let permissions: Promise<unknown> = Promise.resolve();
    let result: HarnessTurnResult;
    let instructions: string;
    let plans = Promise.resolve();
    let planError: unknown;
    let usage: ProviderUsage | undefined;
    let knobs: EffectiveModelKnobs | undefined;
    const startedAtUnixMs = Date.now();
    const trace = options.diagnostics?.begin({}, "harness");
    let finished = false;
    try {
      // Appended instructions are part of the native transcript. Replaying a changed
      // policy on top of the old one leaves both active in append-only agents.
      const systemPrompt = options.resolveSystemPrompt();
      instructions = hash(systemPrompt);
      const tokens = options.getLatestInputTokens();
      knobs = resolveEffectiveKnobs({
        profile: binding.profile,
        selection: binding.selection,
        ...(tokens !== undefined ? { lastInputTokens: tokens } : {}),
      });
      const resume = await takeCursor(file, prior, prefix, instructions, knobs.effort);
      if (!resume) prefix.reset();
      signal.throwIfAborted();
      let fullHistory: string | undefined;
      result = await providerRuntime.registry.runHarnessTurn(binding.config, binding.instanceId, {
        threadId: sessionId,
        cwd: workspaceRoot,
        model: binding.modelName,
        knobs,
        getHistory: () => (fullHistory ??= renderHarnessHistory(prior)),
        ...(resume ? { resume } : {}),
        prompt,
        images,
        ...(audio.length ? { audio } : {}),
        signal,
        systemPrompt,
        lifetime: options.lifetime,
        mcpServers: bridge.servers,
        askQuestions: async (questions, nativeId) => {
          if (!ctx.askQuestions || signal.aborted) return { status: "skipped" };
          return ctx.askQuestions({
            questions,
            toolName: "ask_questions",
            toolCallId: (nativeId && calls.get(nativeId)) || randomUUID(),
            request: { name: "ask_questions", ...questions },
          });
        },
        requestPermission: (tool, presentation) => {
          classify(tool, presentation);
          const decision = permissions.then(async () => {
            const id = idFor(tool);
            authorized.delete(id);
            const post = await authorizeHarnessTool(
              ctx,
              options.service,
              tool,
              id,
              workspaceRoot,
              presentation,
            );
            if (typeof post !== "function") return post;
            await changes.allowed(tool, id);
            if (signal.aborted) return "cancelled" as const;
            authorized.set(id, { post, startedAt: Date.now() });
            return "allow" as const;
          });
          permissions = decision.catch(() => undefined);
          return decision;
        },
        emit(event, presentation) {
          trace?.provider.add(event.type);
          // The cancellation reply can still carry the final measured turn totals.
          if (event.type === "usage") usage = updateUsage(usage, event.usage);
          if (signal.aborted) return;
          switch (event.type) {
            case "session-title":
              options.onTitle?.(event.title);
              break;
            case "plan": {
              if (
                event.entries.length > SESSION_TODO_MAX_ITEMS ||
                event.entries.some((e) => !e.title.trim())
              )
                break;
              const items = event.entries.map((entry, index) => ({
                ...entry,
                id: "plan-" + (index + 1),
              }));
              plans = plans
                .then(async () => {
                  if (signal.aborted) return;
                  const store = createSessionTodoStore({ spiritDataDir, sessionId });
                  await store.write(items);
                  if (!signal.aborted) emit({ kind: "plan-updated", entries: event.entries });
                })
                .catch((error: unknown) => {
                  planError = error;
                });
              break;
            }
            case "text-delta":
              thought = "";
              emit({ kind: "assistant-chunk", text: event.delta });
              break;
            case "reasoning-delta":
              thought += event.delta;
              emit({ kind: "update-pending-assistant-thinking", text: thought });
              break;
            case "usage": {
              const {
                inputTokens,
                outputTokens,
                totalTokens,
                reasoningTokens,
                cacheReadTokens,
                contextWindow,
              } = event.usage;
              emit({
                kind: "context-usage-updated",
                usage: {
                  inputTokens,
                  outputTokens,
                  totalTokens: totalTokens ?? inputTokens + outputTokens,
                  ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
                  ...(cacheReadTokens !== undefined ? { cachedInputTokens: cacheReadTokens } : {}),
                  ...(contextWindow ? { contextWindow } : {}),
                },
              });
              break;
            }
            case "tool": {
              thought = "";
              if (
                event.phase === "update" &&
                provisional.has(event.tool.id) &&
                event.tool.operation.kind === "external" &&
                !event.tool.operation.mcp &&
                !presentation
              )
                return;
              if (classify(event.tool, presentation)) return;
              if (event.phase === "done") void changes.done(event.tool);
              if (event.phase === "error") changes.failed(event.tool);
              const call = describeEvent(event.tool, presentation);
              if (event.phase === "update") {
                const op = event.tool.operation;
                const raw = event.output;
                const output =
                  raw &&
                  typeof raw === "object" &&
                  !Array.isArray(raw) &&
                  typeof raw.output === "string"
                    ? raw.output
                    : outputText(raw);
                emit({
                  kind: "tool-execution-ui-updated",
                  toolCallId: call.toolCallId,
                  toolName: call.toolName,
                  argumentsJson: JSON.stringify(call.request),
                  hostUi: {
                    ...call.hostUi,
                    nativeProgress: {
                      ...(op.kind === "external" ? { title: op.title } : {}),
                      ...(raw !== undefined ? { output: output.slice(-16384) } : {}),
                    },
                  },
                });
              } else if (event.phase === "start") {
                const start = { kind: "tool-call-started" as const, ...call };
                // Some agents send a title first, and identify the MCP server only in the final update.
                if (
                  bridge.servers.length &&
                  event.tool.operation.kind === "external" &&
                  !event.tool.operation.mcp &&
                  !presentation
                )
                  provisional.set(event.tool.id, ctx.deferToolStart(start));
                else emit(start);
              } else {
                const output = outputText(event.output);
                const failed = event.phase === "error";
                const pending = authorized.get(call.toolCallId);
                if (pending) {
                  authorized.delete(call.toolCallId);
                  const durationMs = Math.max(0, Date.now() - pending.startedAt);
                  // Provider events are synchronous. Drain hooks in completion order before checkpointing.
                  postHooks = postHooks
                    .then(() => pending.post(output, failed, durationMs))
                    .catch((error: unknown) => {
                      postError ??= error;
                    });
                }
                emit({
                  kind: "tool-execution-finished",
                  execution: { ...call, output, failed },
                });
              }
              break;
            }
          }
        },
      });
      trace?.finishReason(result.stopReason);
      finished = result.stopReason === "end_turn";
      if (result.sessionId && result.stopReason === "end_turn" && !signal.aborted) {
        // Reuse exactly the bytes sent to the provider, including on cold starts.
        prefix.extend(prior, prior.length, resume?.delta ?? fullHistory);
      }
    } finally {
      authorized.clear();
      if (usage) trace?.measured();
      trace?.close(signal.aborted ? "cancelled" : finished ? "completed" : "failed");
      if (usage && knobs)
        options.recordUsage({
          startedAtUnixMs,
          harness: "provider",
          providerId: binding.providerId,
          instanceId: binding.instanceId,
          model: binding.modelName,
          purpose: "agent",
          knobs,
          usage,
        });
      options.onTitle?.();
      await Promise.all([bridge.dispose(), changes.flush(), plans, postHooks]);
    }
    signal.throwIfAborted();
    if (planError) throw planError;
    if (postError) throw postError;
    if (result.stopReason !== "end_turn") throw new Error("Agent stopped: " + result.stopReason);
    const suggestion = result.suggestion === undefined ? {} : { suggestion: result.suggestion };
    if (!result.sessionId) return suggestion;
    ctx.flushOutput();
    const marker = randomUUID();
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    await writeFile(
      file,
      JSON.stringify({
        marker,
        instructions,
        effort: knobs.effort ?? null,
        sessionId: result.sessionId,
        prefix: prefix.extend(ctx.history),
      }),
      { mode: 0o600, flag: "wx", signal },
    );
    return { ...suggestion, checkpoint: { harnessCheckpoint: marker } };
  };
}
