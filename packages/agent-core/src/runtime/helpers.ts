import { readFile, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";

import {
  cloneLlmProviderState,
  cloneLlmMessageContent,
  createLlmMessageContentFromText,
  createLlmMessageContentFromTextAndImages,
  llmMessageImagePaths,
  llmMessageVideoPaths,
  normalizeStoredLlmMessage,
  type JsonValue,
  type LlmMessage,
  type LlmMessageContent,
  type ToolExecutionOutput,
} from "../ports.js";

import { CONTEXT_INJECTION_MAX_BYTES, decodeUtf8, sliceUtf8Head } from "../context-budget.js";
import { formatUserMessageContentForLlm } from "./user-turn-timestamp.js";
import type {
  AgentRuntimeOptions,
  DeferredUserGuidance,
  PendingMcpResource,
  PendingWorkspaceFile,
  PendingWorkspaceTextFile,
  RuntimeApprovalDecision,
  RuntimeToolArtifact,
  RuntimeTurnContext,
} from "./types.js";

export function createTurnContext<ToolRequest>(): RuntimeTurnContext<ToolRequest> {
  return {
    requestTrace: [],
    toolExecutions: [],
    compactions: [],
    autoCompactAttempts: 0,
    deferredUserGuidances: [],
    autoReviewCache: new Map(),
  };
}

export function buildToolContinuationStateFromHistory<Config, State, ToolRequest>(
  options: Pick<
    AgentRuntimeOptions<Config, State, ToolRequest>,
    "createContinuationState" | "createToolAgentState"
  >,
  historyStore: readonly LlmMessage[],
  pendingUserInput: string,
): State {
  return options.createContinuationState
    ? options.createContinuationState([...historyStore])
    : options.createToolAgentState([...historyStore], pendingUserInput);
}

export function resolveFinalAssistantHistoryMessage<Config, State, ToolRequest>(
  options: Pick<
    AgentRuntimeOptions<Config, State, ToolRequest>,
    "finalAssistantHistoryMessageFromState"
  >,
  state: State,
  assistantText: string,
): LlmMessage {
  return (
    options.finalAssistantHistoryMessageFromState?.(state, assistantText) ?? {
      role: "assistant",
      content: createLlmMessageContentFromText(assistantText),
    }
  );
}

interface DeferredUserGuidanceRuntime<State, ToolRequest> {
  options: Pick<
    AgentRuntimeOptions<unknown, State, ToolRequest>,
    "appendUserLlmMessage" | "appendUserMessage" | "createToolAgentState"
  >;
  historyStore: LlmMessage[];
  pendingUserTurnStore: string | undefined;
  drainRuntimeDeferredGuidances?: () => DeferredUserGuidance[];
  flushPendingHookContexts?: () => boolean;
}

export function formatApprovalRejectionText(
  decision: Extract<RuntimeApprovalDecision, { kind: "deny" | "guidance" }>,
): string {
  if (decision.resultText?.trim()) {
    return decision.resultText;
  }
  return decision.kind === "guidance"
    ? "[denied by user] tool call rejected by user guidance"
    : "[denied by user] tool call rejected by user approval policy";
}

interface LoopContinuationGuidanceRuntime<State, ToolRequest> {
  options: Pick<
    AgentRuntimeOptions<unknown, State, ToolRequest>,
    "appendUserMessage" | "createToolAgentState"
  >;
  historyStore: LlmMessage[];
  pendingUserTurnStore: string | undefined;
}

export function enqueueDeferredUserGuidance<ToolRequest>(
  turn: RuntimeTurnContext<ToolRequest>,
  userMessage: string,
  historyContent?: LlmMessageContent,
): void {
  const trimmed = userMessage.trim();
  if (!trimmed) {
    return;
  }

  turn.deferredUserGuidances.push({
    userMessage: trimmed,
    contentForLlm: formatUserMessageContentForLlm(trimmed),
    ...(historyContent ? { historyContent: cloneLlmMessageContent(historyContent) } : {}),
  });
}

export function enqueueDeferredToolOutputGuidance<ToolRequest>(
  turn: RuntimeTurnContext<ToolRequest>,
  toolName: string,
  output: ToolExecutionOutput,
): void {
  const imagePaths = llmMessageImagePaths(output.content);
  const videoPaths = llmMessageVideoPaths(output.content);
  if (imagePaths.length === 0 && videoPaths.length === 0) {
    return;
  }

  const guidanceMessage =
    output.summaryText.trim() ||
    `[tool output] ${toolName} returned ${imagePaths.length > 0 && videoPaths.length > 0 ? "media" : imagePaths.length > 0 ? "images" : "videos"}.`;
  enqueueDeferredUserGuidance(
    turn,
    guidanceMessage,
    createLlmMessageContentFromTextAndImages(
      formatUserMessageContentForLlm(guidanceMessage),
      imagePaths,
      videoPaths,
    ),
  );
}

export const MISSING_TOOL_RESULT_PLACEHOLDER =
  "[tool result unavailable] missing tool result recovered in session history";

function assistantToolCallIdsMissingResults(history: readonly LlmMessage[]): string[] {
  const missing: string[] = [];

  for (let index = 0; index < history.length; index += 1) {
    const message = history[index]!;
    if (message.role !== "assistant" || !message.toolCalls?.length) {
      continue;
    }

    for (const toolCall of message.toolCalls) {
      const hasResult = history.some(
        (candidate, candidateIndex) =>
          candidateIndex > index &&
          candidate.role === "tool" &&
          candidate.toolCallId === toolCall.id,
      );
      if (!hasResult) {
        missing.push(toolCall.id);
      }
    }
  }

  return missing;
}

/** Whether every tool call declared by assistant messages in history has a corresponding tool message (consistent with the AI SDK MissingToolResults check). */
export function hasUnansweredAssistantToolCalls(history: readonly LlmMessage[]): boolean {
  return assistantToolCallIdsMissingResults(history).length > 0;
}

export function repairMissingToolResultsInHistory(history: readonly LlmMessage[]): LlmMessage[] {
  const repaired: LlmMessage[] = [];

  for (let index = 0; index < history.length; index += 1) {
    const message = history[index]!;
    repaired.push({
      role: message.role,
      content: cloneLlmMessageContent(message.content),
      ...(message.toolCallId !== undefined ? { toolCallId: message.toolCallId } : {}),
      ...(message.toolCalls !== undefined
        ? {
            toolCalls: message.toolCalls.map((toolCall) => ({
              id: toolCall.id,
              name: toolCall.name,
              argumentsJson: toolCall.argumentsJson,
            })),
          }
        : {}),
      ...(message.providerState !== undefined
        ? { providerState: cloneLlmProviderState(message.providerState) }
        : {}),
    });

    if (message.role !== "assistant" || !message.toolCalls?.length) {
      continue;
    }

    for (const toolCall of message.toolCalls) {
      const hasResult = history.some(
        (candidate, candidateIndex) =>
          candidateIndex > index &&
          candidate.role === "tool" &&
          candidate.toolCallId === toolCall.id,
      );
      if (!hasResult) {
        repaired.push({
          role: "tool",
          toolCallId: toolCall.id,
          content: createLlmMessageContentFromText(MISSING_TOOL_RESULT_PLACEHOLDER),
        });
      }
    }
  }

  return repaired;
}

export function toolArtifactsFromOutput(
  output: ToolExecutionOutput,
): RuntimeToolArtifact[] | undefined {
  const artifacts: RuntimeToolArtifact[] = [];
  for (const part of output.content) {
    if (part.type === "image") {
      artifacts.push({ kind: "image", path: part.path });
      continue;
    }
    if (part.type === "video") {
      artifacts.push({ kind: "video", path: part.path });
    }
  }

  return artifacts.length > 0 ? artifacts : undefined;
}

export function applyDeferredUserGuidance<State, ToolRequest>(
  runtime: DeferredUserGuidanceRuntime<State, ToolRequest>,
  state: State,
  pendingUserInput: string,
  turn: RuntimeTurnContext<ToolRequest>,
): { state: State; pendingUserInput: string } {
  const flushedContexts = runtime.flushPendingHookContexts?.() ?? false;
  const runtimeDeferred = runtime.drainRuntimeDeferredGuidances?.() ?? [];
  if (turn.deferredUserGuidances.length === 0 && runtimeDeferred.length === 0) {
    if (!flushedContexts) {
      return { state, pendingUserInput };
    }
    return {
      state: runtime.options.createToolAgentState(runtime.historyStore, pendingUserInput),
      pendingUserInput,
    };
  }

  const deferred = [...turn.deferredUserGuidances, ...runtimeDeferred];
  turn.deferredUserGuidances = [];

  let nextState = state;
  let nextPendingUserInput = pendingUserInput;
  let requiresStateRebuild = flushedContexts || !runtime.options.appendUserMessage;
  for (const item of deferred) {
    const historyContent = item.historyContent
      ? cloneLlmMessageContent(item.historyContent)
      : createLlmMessageContentFromText(item.contentForLlm);
    const historyMessage: LlmMessage = {
      role: "user",
      content: historyContent,
    };

    runtime.historyStore.push(historyMessage);
    nextPendingUserInput = item.userMessage;

    if (item.historyContent) {
      if (runtime.options.appendUserLlmMessage) {
        nextState = runtime.options.appendUserLlmMessage(nextState, historyMessage);
        continue;
      }

      requiresStateRebuild = true;
      continue;
    }

    if (!runtime.options.appendUserMessage) {
      requiresStateRebuild = true;
      continue;
    }

    if (runtime.options.appendUserMessage) {
      nextState = runtime.options.appendUserMessage(nextState, item.contentForLlm);
    }
  }

  runtime.pendingUserTurnStore = nextPendingUserInput;
  if (requiresStateRebuild) {
    nextState = runtime.options.createToolAgentState(runtime.historyStore, nextPendingUserInput);
  }

  return {
    state: nextState,
    pendingUserInput: nextPendingUserInput,
  };
}

export function appendLoopContinuationGuidance<State, ToolRequest>(
  runtime: LoopContinuationGuidanceRuntime<State, ToolRequest>,
  state: State,
  originalUserInput: string,
): State {
  const guidance = formatLoopContinuationGuidance(originalUserInput);
  const contentForLlm = formatUserMessageContentForLlm(guidance);
  runtime.historyStore.push({
    role: "user",
    content: createLlmMessageContentFromText(contentForLlm),
  });
  runtime.pendingUserTurnStore = originalUserInput;

  if (runtime.options.appendUserMessage) {
    return runtime.options.appendUserMessage(state, contentForLlm);
  }

  return runtime.options.createToolAgentState(runtime.historyStore, originalUserInput);
}

export function formatLoopContinuationGuidance(originalUserInput: string): string {
  const original = originalUserInput.trim() || "(empty original user request)";
  return [
    "Revisit the user's goal and the results so far. Continue with useful improvements or verification within the requested scope, respecting any explicit iteration requirement. Call tools.finish_task(...) inside execute when the requested work is complete; if blocked, explain what is needed.",
    "",
    "Original user request:",
    original,
  ].join("\n");
}

export function cloneHistory(history: LlmMessage[]): LlmMessage[] {
  return history.map((message) => ({
    role: message.role,
    content: cloneLlmMessageContent(message.content),
    ...(message.toolCallId !== undefined ? { toolCallId: message.toolCallId } : {}),
    ...(message.toolCalls !== undefined
      ? {
          toolCalls: message.toolCalls.map((toolCall) => ({
            id: toolCall.id,
            name: toolCall.name,
            argumentsJson: toolCall.argumentsJson,
          })),
        }
      : {}),
    ...(message.providerState !== undefined
      ? { providerState: cloneLlmProviderState(message.providerState) }
      : {}),
  }));
}

export function renderError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

export function referencedPathsFromInput(input: string): string[] {
  const seen = new Set<string>();
  const paths: string[] = [];

  for (const token of input.split(/\s+/u)) {
    const path = token.startsWith("@") ? token.slice(1) : undefined;
    if (!path) {
      continue;
    }

    const normalized = path.replace(/\\/gu, "/");
    if (seen.has(normalized)) {
      continue;
    }

    seen.add(normalized);
    paths.push(normalized);
  }

  return paths;
}

export async function pendingWorkspaceFilesFromInput(
  workspaceRoot: string,
  text: string,
): Promise<PendingWorkspaceFile[]> {
  const files: PendingWorkspaceFile[] = [];

  for (const path of referencedPathsFromInput(text)) {
    try {
      files.push(await pendingWorkspaceFileFromPath(workspaceRoot, path));
    } catch {
      // Consistent with Rust: ignore references that do not exist, are unreadable, or are unsupported.
    }
  }

  return files;
}

export function formatPendingWorkspaceFileContext(file: PendingWorkspaceTextFile): string {
  return [
    "[WORKSPACE_FILE]",
    `path: ${file.path}`,
    `attached_at_unix_ms: ${file.attachedAtUnixMs}`,
    `bytes: ${file.totalBytes}`,
    `truncated: ${file.truncated}`,
    "",
    file.content,
  ].join("\n");
}

export function pendingMcpResourceFromReadResult(
  server: string,
  displayName: string,
  requestedUri: string,
  value: JsonValue,
): PendingMcpResource {
  const contents =
    isJsonObject(value) && Array.isArray(value.contents) ? value.contents : undefined;
  if (!contents || contents.length === 0) {
    throw new Error(`MCP resource returned empty: ${requestedUri}`);
  }

  const renderedSections: string[] = [];
  let mimeType: string | undefined;
  let finalUri = requestedUri;

  for (const content of contents) {
    if (!isJsonObject(content)) {
      renderedSections.push(safePrettyJson(content));
      continue;
    }

    if (typeof content.uri === "string") {
      finalUri = content.uri;
    }
    if (mimeType === undefined && typeof content.mimeType === "string") {
      mimeType = content.mimeType;
    }

    if (typeof content.text === "string") {
      renderedSections.push(content.text);
      continue;
    }

    if (typeof content.blob === "string") {
      renderedSections.push(`[blob base64 omitted, ${Array.from(content.blob).length} chars]`);
      continue;
    }

    renderedSections.push(safePrettyJson(content));
  }

  return {
    server,
    displayName,
    uri: finalUri,
    ...(mimeType !== undefined ? { mimeType } : {}),
    readAtUnixMs: Date.now(),
    content: renderedSections.join("\n\n---\n\n"),
  };
}

export function shortLabelForPendingMcpResource(resource: PendingMcpResource): string {
  return `${resource.server} -> ${resource.uri}`;
}

export function formatPendingMcpResourceContext(resource: PendingMcpResource): string {
  return [
    "[MCP_RESOURCE]",
    `server: ${resource.server}`,
    `display_name: ${resource.displayName}`,
    `uri: ${resource.uri}`,
    `mime_type: ${resource.mimeType ?? "application/octet-stream"}`,
    `read_at_unix_ms: ${resource.readAtUnixMs}`,
    "",
    resource.content,
  ].join("\n");
}

export function promptMessagesFromValue(value: JsonValue): LlmMessage[] {
  const messages =
    isJsonObject(value) && Array.isArray(value.messages) ? value.messages : undefined;
  if (!messages) {
    throw new Error("MCP prompt returned an invalid format: missing messages");
  }

  return messages.map((message) => {
    if (!isJsonObject(message)) {
      throw new Error("MCP prompt message has an invalid format");
    }

    return normalizeStoredLlmMessage({
      role: normalizePromptRole(typeof message.role === "string" ? message.role : "user"),
      content: promptContentToText(message.content),
    });
  });
}

export function toolNameFromRequest(request: unknown): string {
  if (typeof request === "object" && request !== null && "name" in request) {
    const name = (request as { name?: unknown }).name;
    if (typeof name === "string" && name.trim()) {
      return name;
    }
  }

  return "manual";
}

export function isCompatibleContinuedToolRequest(original: unknown, continued: unknown): boolean {
  if (toolNameFromRequest(original) !== toolNameFromRequest(continued)) {
    return false;
  }

  return (
    compareOptionalStringField(original, continued, "extension_id") &&
    compareOptionalStringField(original, continued, "tool_name")
  );
}

function compareOptionalStringField(left: unknown, right: unknown, field: string): boolean {
  const leftValue = readOptionalStringField(left, field);
  const rightValue = readOptionalStringField(right, field);

  if (leftValue === undefined && rightValue === undefined) {
    return true;
  }

  return leftValue !== undefined && leftValue === rightValue;
}

function readOptionalStringField(value: unknown, field: string): string | undefined {
  if (typeof value !== "object" || value === null || !(field in value)) {
    return undefined;
  }

  const candidate = (value as Record<string, unknown>)[field];
  return typeof candidate === "string" ? candidate : undefined;
}

async function pendingWorkspaceFileFromPath(
  workspaceRoot: string,
  referencePath: string,
): Promise<PendingWorkspaceFile> {
  const normalizedReference = referencePath.replace(/\\/gu, "/");
  if (
    isAbsolute(referencePath) ||
    normalizedReference.startsWith("/") ||
    normalizedReference.split("/").some((segment) => segment === "..")
  ) {
    throw new Error(`Referencing files outside the workspace is not supported: ${referencePath}`);
  }

  const workspaceRootResolved = resolve(workspaceRoot);
  const target = resolve(workspaceRootResolved, referencePath);
  const relativeTarget = relative(workspaceRootResolved, target);
  if (relativeTarget.startsWith("..") || isAbsolute(relativeTarget)) {
    throw new Error(`Referencing files outside the workspace is not supported: ${referencePath}`);
  }

  const metadata = await stat(target);
  if (!metadata.isFile()) {
    throw new Error(`Not a referenceable file: ${target}`);
  }

  const bytes = await readFile(target);
  if (detectPendingWorkspaceImageFile(target, bytes)) {
    return {
      kind: "image",
      path: relativeTarget.replace(/\\/gu, "/"),
      attachedAtUnixMs: Date.now(),
    };
  }

  if (hasPendingWorkspaceImageExtension(target)) {
    throw new Error(`Image file validation failed: ${referencePath}`);
  }

  if (detectPendingWorkspaceVideoFile(target, bytes)) {
    return {
      kind: "video",
      path: relativeTarget.replace(/\\/gu, "/"),
      attachedAtUnixMs: Date.now(),
    };
  }

  if (hasPendingWorkspaceVideoExtension(target)) {
    throw new Error(`Video file validation failed: ${referencePath}`);
  }

  if (bytes.includes(0)) {
    throw new Error(`Referencing binary files is not supported yet: ${referencePath}`);
  }

  const truncated = bytes.length > CONTEXT_INJECTION_MAX_BYTES;
  const content = truncated
    ? `${decodeUtf8(sliceUtf8Head(bytes, CONTEXT_INJECTION_MAX_BYTES))}\n\n...<file content truncated>`
    : bytes.toString("utf8");

  return {
    kind: "text",
    path: relativeTarget.replace(/\\/gu, "/"),
    totalBytes: bytes.length,
    truncated,
    attachedAtUnixMs: Date.now(),
    content,
  };
}

function hasPendingWorkspaceImageExtension(filePath: string): boolean {
  const extension = filePath.toLowerCase();
  return (
    extension.endsWith(".bmp") ||
    extension.endsWith(".png") ||
    extension.endsWith(".jpg") ||
    extension.endsWith(".jpeg") ||
    extension.endsWith(".gif") ||
    extension.endsWith(".webp") ||
    extension.endsWith(".ico")
  );
}

function hasPendingWorkspaceVideoExtension(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  return (
    lower.endsWith(".3gp") ||
    lower.endsWith(".3gpp") ||
    lower.endsWith(".avi") ||
    lower.endsWith(".flv") ||
    lower.endsWith(".mov") ||
    lower.endsWith(".mp4") ||
    lower.endsWith(".mpeg") ||
    lower.endsWith(".mpg") ||
    lower.endsWith(".webm") ||
    lower.endsWith(".wmv")
  );
}

function detectPendingWorkspaceVideoFile(filePath: string, bytes: Uint8Array): boolean {
  if (!hasPendingWorkspaceVideoExtension(filePath)) {
    return false;
  }

  const lower = filePath.toLowerCase();
  if (
    lower.endsWith(".mp4") ||
    lower.endsWith(".mov") ||
    lower.endsWith(".3gp") ||
    lower.endsWith(".3gpp")
  ) {
    return hasAsciiBytePrefix(bytes, "ftyp", 4);
  }
  if (lower.endsWith(".webm")) {
    return hasBytePrefix(bytes, [0x1a, 0x45, 0xdf, 0xa3]);
  }
  if (lower.endsWith(".avi")) {
    return hasAsciiBytePrefix(bytes, "RIFF") && hasAsciiBytePrefix(bytes.slice(8), "AVI ");
  }
  if (lower.endsWith(".wmv")) {
    return hasBytePrefix(bytes, [0x30, 0x26, 0xb2, 0x75]);
  }
  if (lower.endsWith(".mpeg") || lower.endsWith(".mpg")) {
    return (
      hasBytePrefix(bytes, [0x00, 0x00, 0x01, 0xba]) ||
      hasBytePrefix(bytes, [0x00, 0x00, 0x01, 0xb3])
    );
  }
  if (lower.endsWith(".flv")) {
    return hasAsciiBytePrefix(bytes, "FLV");
  }

  return true;
}

function detectPendingWorkspaceImageFile(filePath: string, bytes: Uint8Array): boolean {
  if (!hasPendingWorkspaceImageExtension(filePath)) {
    return false;
  }

  const lower = filePath.toLowerCase();
  if (lower.endsWith(".bmp")) {
    return hasAsciiBytePrefix(bytes, "BM");
  }
  if (lower.endsWith(".png")) {
    return hasBytePrefix(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  }
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) {
    return hasBytePrefix(bytes, [0xff, 0xd8, 0xff]);
  }
  if (lower.endsWith(".gif")) {
    return hasAsciiBytePrefix(bytes, "GIF87a") || hasAsciiBytePrefix(bytes, "GIF89a");
  }
  if (lower.endsWith(".webp")) {
    return hasAsciiBytePrefix(bytes, "RIFF") && hasAsciiBytePrefix(bytes.slice(8), "WEBP");
  }
  if (lower.endsWith(".ico")) {
    return hasBytePrefix(bytes, [0x00, 0x00, 0x01, 0x00]);
  }

  return false;
}

function hasBytePrefix(bytes: Uint8Array, prefix: readonly number[]): boolean {
  if (bytes.length < prefix.length) {
    return false;
  }

  return prefix.every((value, index) => bytes[index] === value);
}

function hasAsciiBytePrefix(bytes: Uint8Array, prefix: string, offset = 0): boolean {
  const expected = Array.from(prefix, (char) => char.charCodeAt(0));
  if (bytes.length < offset + expected.length) {
    return false;
  }

  return expected.every((value, index) => bytes[offset + index] === value);
}

function normalizePromptRole(role: string): "system" | "user" | "assistant" {
  if (role === "assistant") {
    return "assistant";
  }
  if (role === "system") {
    return "system";
  }
  return "user";
}

function promptContentToText(content: JsonValue | undefined): string {
  if (typeof content === "string") {
    return content;
  }

  if (isJsonObject(content) && content.type === "text") {
    return typeof content.text === "string" ? content.text : "";
  }

  return safePrettyJson(content);
}

function safePrettyJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function isJsonObject(value: JsonValue | undefined): value is Record<string, JsonValue> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
