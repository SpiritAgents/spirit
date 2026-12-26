import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { resolveDescribedApprovalGate } from "@spiritagent/agent-core";
import type {
  HarnessContext,
  HarnessDriver,
  JsonObject,
  JsonValue,
  LlmMessage,
  ToolApprovalPrompt,
} from "@spiritagent/agent-core";
import type { HostToolExecutorProxy } from "@spiritagent/agent-core/host-bridge";
import { sessionBlobsDir } from "@spiritagent/config/data-paths";
import {
  resolveEffectiveKnobs,
  type HarnessOperation,
  type HarnessTool,
} from "@spiritagent/provider";
import { computeInstanceConfigHash } from "@spiritagent/provider-host";
import { inferMimeType, type DaemonProviderRuntime } from "../provider-runtime.js";
import type { ExtensionProviderSessionBinding } from "./provider-binding.js";
import { createHarnessMcp } from "./harness-mcp.js";

import type { NodeHostToolService } from "@spiritagent/tools";
type ApprovalService = Pick<
  NodeHostToolService,
  "authorize" | "describeApproval" | "rememberApproval"
>;
interface DriverOptions {
  service: ApprovalService;
  sessionId: string;
  workspaceRoot: string;
  spiritDataDir: string;
  binding: ExtensionProviderSessionBinding;
  providerRuntime: DaemonProviderRuntime;
  toolExecutor: HostToolExecutorProxy;
  resolveInstructions(): string[];
  getLatestInputTokens(): number | undefined;
}

/** Never transport hidden reasoning, native continuity data or live tool protocol frames. */
export function renderHarnessHistory(messages: readonly LlmMessage[]) {
  return messages
    .flatMap((message) => {
      const content = message.content.filter((part) => part.type !== "reasoning");
      if (!content.length && !message.toolCalls?.length && !message.toolCallId) return [];
      return [
        JSON.stringify({
          role: message.role,
          content,
          toolCalls: message.toolCalls,
          toolCallId: message.toolCallId,
          failed: message.providerState?.harnessActivity ? message.providerState.failed : undefined,
        }),
      ];
    })
    .join("\n");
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
    case "delete_file":
    case "read_file":
    case "ls":
      return { name: op.kind, path: op.path };
    case "shell":
      return { name: op.kind, command: op.command, reason: "" };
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
    delete request.reason;
    request.cwd = tool.operation.cwd;
  }
  if (tool.input !== undefined) request.input = tool.input;
  return { toolCallId: id, toolName: tool.operation.kind, request };
}

function preview(op: HarnessOperation, prompt: ToolApprovalPrompt): ToolApprovalPrompt {
  if (op.kind === "shell" && prompt.request?.kind === "shell") {
    return {
      ...prompt,
      request: { ...prompt.request, terminal: op.terminal ?? prompt.request.terminal, reason: "" },
    };
  }
  if (
    (op.kind === "edit_file" || op.kind === "create_file" || op.kind === "delete_file") &&
    (prompt.request?.kind === "edit_file" ||
      prompt.request?.kind === "create_file" ||
      prompt.request?.kind === "delete_file")
  ) {
    const { fileDiffPreview: _localPreview, ...request } = prompt.request;
    if (op.original === undefined || op.modified === undefined) return { ...prompt, request };
    return {
      ...prompt,
      request: {
        ...request,
        fileDiffPreview: {
          path: op.path,
          original: op.original,
          modified: op.modified,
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

export async function authorizeHarnessTool(
  ctx: HarnessContext<JsonValue>,
  executor: ApprovalService,
  tool: HarnessTool,
  id: string,
  cwd: string,
): Promise<"allow" | "deny" | "cancelled"> {
  if (ctx.signal.aborted) return "cancelled";
  const op = tool.operation;
  const call = describe(tool, id);
  const preGate = await ctx.preToolUse(
    { id, name: call.toolName, argumentsJson: JSON.stringify(call.request) },
    call.request,
  );
  if (ctx.signal.aborted) return "cancelled";
  if (preGate.kind === "denied") return "deny";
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
      request: reason ? { ...call.request, hookMessage: reason } : call.request,
      prompt: { kind: "hook", message },
    });
    if (ctx.signal.aborted) return "cancelled";
    return reply.kind === "allow" ? "allow" : "deny";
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
    prompt = preview(op, gate.gate.prompt);
  } else {
    return "allow";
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
  return ctx.signal.aborted ? "cancelled" : "allow";
}

const hash = (value: string) => createHash("sha256").update(value).digest("hex");

/** Consume the private cursor before dispatch. A crash or uncertain delivery must rebuild,
 * never blindly resume a native transcript which may have advanced past this thread. */
async function takeCursor(file: string, history: readonly LlmMessage[]) {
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
    !("prefix" in data)
  )
    return;
  const index = history.findIndex((msg) => msg.providerState?.harnessCheckpoint === data.marker);
  if (index < 0 || hash(renderHarnessHistory(history.slice(0, index))) !== data.prefix) return;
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
  return async (ctx) => {
    const { signal, history, emit } = ctx;
    signal.throwIfAborted();
    const current = ctx.continuation ? undefined : history.at(-1);
    if (!ctx.continuation && current?.role !== "user")
      throw new Error("Expected a user message for the harness turn.");
    const prior = history.slice(0, current ? -1 : history.length);
    const prompt = current
      ? current.content
          .map((part) =>
            part.type === "text" ? part.text : part.type === "image" ? "" : JSON.stringify(part),
          )
          .filter(Boolean)
          .join("\n")
      : "Continue the previous response.";
    const images = await Promise.all(
      (current?.content ?? []).flatMap((part) =>
        part.type !== "image"
          ? []
          : [
              (async () => {
                const mime = inferMimeType(part.path);
                if (!mime.startsWith("image/")) throw new Error("Unsupported image attachment.");
                return (
                  "data:" +
                  mime +
                  ";base64," +
                  (await readFile(part.path, { signal })).toString("base64")
                );
              })(),
            ],
      ),
    );
    const bridge = await createHarnessMcp({
      toolExecutor,
      signal,
      emit,
      preToolUse: ctx.preToolUse,
      approve: async (input, signal) => (await ctx.approve(input, signal)).kind === "allow",
    });
    const calls = new Map<string, string>();
    const idFor = (tool: HarnessTool) => {
      let id = calls.get(tool.id);
      if (!id) {
        id = randomUUID();
        calls.set(tool.id, id);
      }
      return id;
    };
    let thought = "";
    try {
      const resume = await takeCursor(file, prior);
      const tokens = options.getLatestInputTokens();
      const result = await providerRuntime.registry.runHarnessTurn(
        binding.config,
        binding.instanceId,
        {
          threadId: sessionId,
          cwd: workspaceRoot,
          model: binding.modelName,
          knobs: resolveEffectiveKnobs({
            profile: binding.profile,
            selection: binding.selection,
            ...(tokens !== undefined ? { lastInputTokens: tokens } : {}),
          }),
          history: renderHarnessHistory(prior),
          ...(resume ? { resume } : {}),
          prompt,
          images,
          signal,
          instructions: options.resolveInstructions(),
          mcpServers: bridge.servers,
          requestPermission: (tool) =>
            authorizeHarnessTool(ctx, options.service, tool, idFor(tool), workspaceRoot),
          emit(event) {
            if (signal.aborted) return;
            switch (event.type) {
              case "text-delta":
                thought = "";
                emit({ kind: "assistant-chunk", text: event.delta });
                break;
              case "reasoning-delta":
                thought += event.delta;
                emit({ kind: "update-pending-assistant-thinking", text: thought });
                break;
              case "usage":
                emit({
                  kind: "context-usage-updated",
                  usage: {
                    ...event.usage,
                    totalTokens: event.usage.inputTokens + event.usage.outputTokens,
                  },
                });
                break;
              case "tool": {
                thought = "";
                if (bridge.handles(event.tool)) return;
                const call = describe(event.tool, idFor(event.tool));
                if (event.phase === "start") emit({ kind: "tool-call-started", ...call });
                else
                  emit({
                    kind: "tool-execution-finished",
                    execution: {
                      ...call,
                      output: outputText(event.output),
                      failed: event.phase === "error",
                    },
                  });
                break;
              }
            }
          },
        },
      );
      signal.throwIfAborted();
      if (result.stopReason !== "end_turn") throw new Error("Agent stopped: " + result.stopReason);
      if (!result.sessionId) return {};
      const marker = randomUUID();
      await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      await writeFile(
        file,
        JSON.stringify({
          marker,
          sessionId: result.sessionId,
          prefix: hash(renderHarnessHistory(ctx.history)),
        }),
        { mode: 0o600, flag: "wx", signal },
      );
      return { checkpoint: { harnessCheckpoint: marker } };
    } finally {
      await bridge.dispose();
    }
  };
}
