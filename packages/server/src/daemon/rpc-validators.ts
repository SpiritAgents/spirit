import {
  HOOK_EVENT_NAMES,
  type AskQuestionsResult,
  type AssistantAuxArchiveEntry,
  type BackgroundTaskNotification,
  type ChatArchive,
  type ChatRole,
  type HookEventName,
  type LlmContentPart,
  type LlmToolCall,
  type PendingWorkspaceFile,
  type RuntimeApprovalDecision,
  type StoredLlmMessageArchiveEntry,
  type SubagentSessionArchiveEntry,
  type SubagentSessionStatus,
  type ToolAgentActiveSkill,
  type ToolAgentActiveSkillResourceEntry,
  type ToolAgentInstructionScope,
} from "@spiritagent/agent-core";
import type {
  ConversationMessageSnapshot,
  DesktopAgentsConfigUpdate,
  DesktopDreamConfigUpdate,
  DesktopExtensionWebViewState,
  DesktopWebHostConfigUpdate,
  UpdateConfigRequest,
} from "@spiritagent/api/types";
import type { AutomationTriggerPollTarget } from "@spiritagent/automations/trigger-provider";
import { SpiritConfigSchemaError, type ModelRef } from "@spiritagent/config";
import {
  validateModelProfileOverride,
  type ProviderCredentialChannel,
  type ProviderManualModelEntry,
} from "@spiritagent/config/provider-config";
import {
  SUPPORTED_HOST_EXTENSION_ACTIVATION_EVENTS,
  type HostExtensionActivationEventName,
  type HostExtensionEvent,
  type HostExtensionWebViewEvent,
} from "@spiritagent/extensions";
import type { SaveHookEntryRequest } from "@spiritagent/hooks";
import { EFFORT_TOKENS, type JsonObject, type JsonValue } from "@spiritagent/provider";
import type {
  AddManualModelsToInstanceRequest,
  ConnectProviderInstanceRequest,
  DisconnectProviderInstanceRequest,
  UpdateProviderInstanceRequest,
} from "@spiritagent/provider-host";
import type {
  DesktopExtensionWebViewChange,
  DesktopExtensionWebViewDownload,
  DesktopExtensionWebViewListing,
} from "@spiritagent/sessions/host/extension-web-view-contracts";

import type { ExtensionHostClientEvent } from "../extension-host-bridge.js";
import { JsonRpcInvalidParamsError } from "../protocol/json-rpc.js";
import type { ExtensionHostReplyParams } from "../protocol/methods.js";

const INSTRUCTION_SCOPES = [
  "workspace",
  "user",
  "extension",
] as const satisfies readonly ToolAgentInstructionScope[];

const WORKSPACE_MEDIA_FILE_KINDS = ["image", "video", "audio", "document"] as const;
const CHAT_ROLES = ["system", "user", "assistant", "tool"] as const satisfies readonly ChatRole[];
const SUBAGENT_STATUSES = [
  "bootstrapping",
  "running",
  "completed",
  "failed",
  "blocked",
] as const satisfies readonly SubagentSessionStatus[];
const BACKGROUND_TASK_STATUSES = [
  "starting",
  "running",
  "blocked",
  "waiting-for-background",
  "completed",
  "failed",
  "stopped",
  "interrupted",
] as const;
const APPROVAL_LEVELS = ["default", "bypass-approval"] as const;
const WEBVIEW_CHANGE_KINDS = ["attached", "state", "destroyed"] as const;
const WEBVIEW_DOWNLOAD_STATES = ["progressing", "completed", "cancelled", "interrupted"] as const;
const HOOK_SCOPES = ["user", "workspace"] as const;
const AGENT_MODES = ["agent", "plan", "ask", "debug"] as const;
const TRANSLUCENCY_PREFERENCES = ["off", "sidebar", "all"] as const;
const ACTIVATION_EVENT_SET: ReadonlySet<string> = new Set(
  SUPPORTED_HOST_EXTENSION_ACTIVATION_EVENTS,
);
const HOOK_EVENT_SET: ReadonlySet<string> = new Set(HOOK_EVENT_NAMES);

const FORBIDDEN_RECORD_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

function assertSafeRecordKey(key: string, field: string): void {
  if (FORBIDDEN_RECORD_KEYS.has(key)) {
    throw new JsonRpcInvalidParamsError(`invalid ${field}: forbidden key "${key}"`);
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isJsonValue(value: unknown): value is JsonValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  ) {
    return true;
  }
  if (Array.isArray(value)) {
    return value.every((entry) => isJsonValue(entry));
  }
  if (isPlainRecord(value)) {
    return Object.values(value).every((entry) => entry === undefined || isJsonValue(entry));
  }
  return false;
}

function requirePlainRecord(value: unknown, field: string): Record<string, unknown> {
  if (!isPlainRecord(value)) {
    throw new JsonRpcInvalidParamsError(`invalid ${field}: expected object`);
  }
  return value;
}

function requireJsonObject(value: unknown, field: string): JsonObject {
  const record = requirePlainRecord(value, field);
  if (!isJsonValue(record)) {
    throw new JsonRpcInvalidParamsError(`invalid ${field}: expected JSON object`);
  }
  return record as JsonObject;
}

function requireStringField(
  record: Record<string, unknown>,
  key: string,
  field: string,
  options?: { nonEmpty?: boolean; trim?: boolean },
): string {
  const raw = record[key];
  if (typeof raw !== "string") {
    throw new JsonRpcInvalidParamsError(`invalid ${field}: expected string`);
  }
  const value = options?.trim ? raw.trim() : raw;
  if (options?.nonEmpty && value.trim().length === 0) {
    throw new JsonRpcInvalidParamsError(`invalid ${field}: expected non-empty string`);
  }
  return value;
}

function optionalStringField(
  record: Record<string, unknown>,
  key: string,
  field: string,
  options?: { nonEmpty?: boolean; trim?: boolean; nullable?: boolean },
): string | undefined {
  const raw = record[key];
  if (raw === undefined || (options?.nullable && raw === null)) {
    return undefined;
  }
  return requireStringField(record, key, field, options);
}

function requireBooleanField(record: Record<string, unknown>, key: string, field: string): boolean {
  const raw = record[key];
  if (typeof raw !== "boolean") {
    throw new JsonRpcInvalidParamsError(`invalid ${field}: expected boolean`);
  }
  return raw;
}

function optionalBooleanField(
  record: Record<string, unknown>,
  key: string,
  field: string,
): boolean | undefined {
  const raw = record[key];
  if (raw === undefined) {
    return undefined;
  }
  return requireBooleanField(record, key, field);
}

function requireFiniteNumberField(
  record: Record<string, unknown>,
  key: string,
  field: string,
): number {
  const raw = record[key];
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    throw new JsonRpcInvalidParamsError(`invalid ${field}: expected finite number`);
  }
  return raw;
}

function optionalFiniteNumberField(
  record: Record<string, unknown>,
  key: string,
  field: string,
  options?: { nullable?: boolean },
): number | undefined {
  const raw = record[key];
  if (raw === undefined || (options?.nullable && raw === null)) {
    return undefined;
  }
  return requireFiniteNumberField(record, key, field);
}

function requireEnumField<T extends string>(
  record: Record<string, unknown>,
  key: string,
  allowed: readonly T[],
  field: string,
): T {
  const raw = record[key];
  if (typeof raw !== "string" || !(allowed as readonly string[]).includes(raw)) {
    throw new JsonRpcInvalidParamsError(`invalid ${field}: expected one of ${allowed.join(", ")}`);
  }
  return raw as T;
}

function optionalEnumField<T extends string>(
  record: Record<string, unknown>,
  key: string,
  allowed: readonly T[],
  field: string,
): T | undefined {
  const raw = record[key];
  if (raw === undefined) {
    return undefined;
  }
  return requireEnumField(record, key, allowed, field);
}

export function parseModelRefValue(
  raw: unknown,
  field: string,
  options?: { allowEmpty?: boolean },
): ModelRef {
  const obj = requirePlainRecord(raw, field);
  const providerId = requireStringField(obj, "providerId", `${field}.providerId`);
  const name = requireStringField(obj, "name", `${field}.name`);
  if (options?.allowEmpty && providerId === "" && name === "") {
    return { providerId: "", name: "" };
  }
  if (!providerId.trim() || !name.trim()) {
    throw new JsonRpcInvalidParamsError(
      `invalid ${field}: providerId and name must be non-empty strings`,
    );
  }
  return { providerId, name };
}

export function parsePendingWorkspaceFiles(
  raw: unknown,
  field = "explicitWorkspaceFiles",
): PendingWorkspaceFile[] {
  if (!Array.isArray(raw)) {
    throw new JsonRpcInvalidParamsError(`invalid ${field}: expected array`);
  }
  return raw.map((entry, index) => {
    const itemField = `${field}[${index}]`;
    const obj = requirePlainRecord(entry, itemField);
    const kind = obj["kind"];
    const filePath = requireStringField(obj, "path", `${itemField}.path`, { nonEmpty: true });
    const attachedAtUnixMs = requireFiniteNumberField(
      obj,
      "attachedAtUnixMs",
      `${itemField}.attachedAtUnixMs`,
    );
    if (kind === "text") {
      const totalBytes = requireFiniteNumberField(obj, "totalBytes", `${itemField}.totalBytes`);
      if (totalBytes < 0) {
        throw new JsonRpcInvalidParamsError(
          `invalid ${itemField}.totalBytes: expected non-negative number`,
        );
      }
      const truncated = requireBooleanField(obj, "truncated", `${itemField}.truncated`);
      const content = requireStringField(obj, "content", `${itemField}.content`);
      return {
        kind: "text",
        path: filePath,
        totalBytes,
        truncated,
        attachedAtUnixMs,
        content,
      };
    }
    if (
      typeof kind === "string" &&
      (WORKSPACE_MEDIA_FILE_KINDS as readonly string[]).includes(kind)
    ) {
      return {
        kind: kind as (typeof WORKSPACE_MEDIA_FILE_KINDS)[number],
        path: filePath,
        attachedAtUnixMs,
      };
    }
    throw new JsonRpcInvalidParamsError(
      `invalid ${itemField}.kind: expected "text", "image", "video", "audio", or "document"`,
    );
  });
}

export function parseActiveSkill(raw: unknown, field = "skill"): ToolAgentActiveSkill {
  const obj = requirePlainRecord(raw, field);
  const id = requireStringField(obj, "id", `${field}.id`, { nonEmpty: true });
  const scope = requireEnumField(obj, "scope", INSTRUCTION_SCOPES, `${field}.scope`);
  const name = requireStringField(obj, "name", `${field}.name`, { nonEmpty: true });
  const description = requireStringField(obj, "description", `${field}.description`);
  const skillPath = requireStringField(obj, "path", `${field}.path`, { nonEmpty: true });
  const content = requireStringField(obj, "content", `${field}.content`);
  const truncated = requireBooleanField(obj, "truncated", `${field}.truncated`);
  const resourcesTruncated = requireBooleanField(
    obj,
    "resourcesTruncated",
    `${field}.resourcesTruncated`,
  );
  const rawResources = obj["resources"];
  if (!Array.isArray(rawResources)) {
    throw new JsonRpcInvalidParamsError(`invalid ${field}.resources: expected array`);
  }
  const resources: ToolAgentActiveSkillResourceEntry[] = rawResources.map((entry, index) => {
    const resField = `${field}.resources[${index}]`;
    const resObj = requirePlainRecord(entry, resField);
    return {
      kind: requireStringField(resObj, "kind", `${resField}.kind`, { nonEmpty: true }),
      path: requireStringField(resObj, "path", `${resField}.path`, { nonEmpty: true }),
    };
  });
  return {
    id,
    scope,
    name,
    description,
    path: skillPath,
    content,
    truncated,
    resources,
    resourcesTruncated,
  };
}

export function parseActiveSkills(raw: unknown, field = "activeSkills"): ToolAgentActiveSkill[] {
  if (!Array.isArray(raw)) {
    throw new JsonRpcInvalidParamsError(`invalid ${field}: expected array`);
  }
  return raw.map((entry, index) => parseActiveSkill(entry, `${field}[${index}]`));
}

export function parseApprovalDecision(raw: unknown, field = "decision"): RuntimeApprovalDecision {
  const obj = requirePlainRecord(raw, field);
  const kind = obj["kind"];
  if (kind === "allow") {
    const remember = optionalEnumField(
      obj,
      "remember",
      ["session", "config"] as const,
      `${field}.remember`,
    );
    return remember !== undefined ? { kind: "allow", remember } : { kind: "allow" };
  }
  if (kind === "deny") {
    const resultText = optionalStringField(obj, "resultText", `${field}.resultText`);
    return resultText !== undefined ? { kind: "deny", resultText } : { kind: "deny" };
  }
  if (kind === "guidance") {
    const userMessage = requireStringField(obj, "userMessage", `${field}.userMessage`);
    const resultText = optionalStringField(obj, "resultText", `${field}.resultText`);
    return resultText !== undefined
      ? { kind: "guidance", userMessage, resultText }
      : { kind: "guidance", userMessage };
  }
  throw new JsonRpcInvalidParamsError(
    `invalid ${field}.kind: expected "allow", "deny", or "guidance"`,
  );
}

export function parseAskQuestionsResult(raw: unknown, field = "result"): AskQuestionsResult {
  const obj = requirePlainRecord(raw, field);
  const status = obj["status"];
  if (status === "skipped") {
    return { status: "skipped" };
  }
  if (status === "answered") {
    const rawAnswers = obj["answers"] === undefined ? [] : obj["answers"];
    if (!Array.isArray(rawAnswers)) {
      throw new JsonRpcInvalidParamsError(`invalid ${field}.answers: expected array`);
    }
    const answers: Extract<AskQuestionsResult, { status: "answered" }>["answers"] = rawAnswers.map(
      (entry, index) => {
        const answerField = `${field}.answers[${index}]`;
        const answerObj = requirePlainRecord(entry, answerField);
        const questionId = requireStringField(
          answerObj,
          "questionId",
          `${answerField}.questionId`,
          {
            nonEmpty: true,
          },
        );
        const rawOptionIds =
          answerObj["selectedOptionIds"] === undefined ? [] : answerObj["selectedOptionIds"];
        if (
          !Array.isArray(rawOptionIds) ||
          !rawOptionIds.every((id): id is string => typeof id === "string")
        ) {
          throw new JsonRpcInvalidParamsError(
            `invalid ${answerField}.selectedOptionIds: expected array of strings`,
          );
        }
        const customText = optionalStringField(
          answerObj,
          "customText",
          `${answerField}.customText`,
        );
        return {
          questionId,
          selectedOptionIds: [...rawOptionIds],
          ...(customText !== undefined ? { customText } : {}),
        };
      },
    );
    return { status: "answered", answers };
  }
  throw new JsonRpcInvalidParamsError(`invalid ${field}.status: expected "skipped" or "answered"`);
}

export function parseArchiveMessages(raw: unknown, field = "messages"): ChatArchive["messages"] {
  if (raw === undefined) {
    return [];
  }
  if (!Array.isArray(raw)) {
    throw new JsonRpcInvalidParamsError(`invalid ${field}: expected array`);
  }
  return raw.map((entry, index) => {
    const itemField = `${field}[${index}]`;
    const obj = requirePlainRecord(entry, itemField);
    const role = requireEnumField(obj, "role", ["user", "assistant"] as const, `${itemField}.role`);
    const content = requireStringField(obj, "content", `${itemField}.content`);
    return { role, content };
  });
}

export function parseArchiveAssistantAux(
  raw: unknown,
  field = "assistantAux",
): AssistantAuxArchiveEntry[] {
  if (raw === undefined) {
    return [];
  }
  if (!Array.isArray(raw)) {
    throw new JsonRpcInvalidParamsError(`invalid ${field}: expected array`);
  }
  return raw.map((entry, index) => {
    const itemField = `${field}[${index}]`;
    const obj = requirePlainRecord(entry, itemField);
    const messageIndex = requireFiniteNumberField(obj, "messageIndex", `${itemField}.messageIndex`);
    const thinking = optionalStringField(obj, "thinking", `${itemField}.thinking`, {
      nullable: true,
    });
    const compaction = optionalStringField(obj, "compaction", `${itemField}.compaction`, {
      nullable: true,
    });
    const finishTaskNotice = optionalStringField(
      obj,
      "finishTaskNotice",
      `${itemField}.finishTaskNotice`,
      { nullable: true },
    );
    return {
      messageIndex,
      ...(thinking !== undefined ? { thinking } : {}),
      ...(compaction !== undefined ? { compaction } : {}),
      ...(finishTaskNotice !== undefined ? { finishTaskNotice } : {}),
    };
  });
}

function parseLlmToolCalls(raw: unknown, field: string): LlmToolCall[] {
  if (!Array.isArray(raw)) {
    throw new JsonRpcInvalidParamsError(`invalid ${field}: expected array`);
  }
  return raw.map((entry, index) => {
    const callField = `${field}[${index}]`;
    const obj = requirePlainRecord(entry, callField);
    return {
      id: requireStringField(obj, "id", `${callField}.id`),
      name: requireStringField(obj, "name", `${callField}.name`),
      argumentsJson: requireStringField(obj, "argumentsJson", `${callField}.argumentsJson`),
    };
  });
}

function parseLlmContentPart(raw: unknown, field: string): LlmContentPart {
  const obj = requirePlainRecord(raw, field);
  const type = obj["type"];
  switch (type) {
    case "text":
      return { type: "text", text: requireStringField(obj, "text", `${field}.text`) };
    case "reasoning":
      return { type: "reasoning", text: requireStringField(obj, "text", `${field}.text`) };
    case "image":
    case "video":
    case "audio":
    case "document":
      return { type, path: requireStringField(obj, "path", `${field}.path`) };
    case "provider-tool": {
      const id = requireStringField(obj, "id", `${field}.id`);
      const name = requireStringField(obj, "name", `${field}.name`);
      const label = optionalStringField(obj, "label", `${field}.label`);
      const status = requireEnumField(obj, "status", ["done", "error"] as const, `${field}.status`);
      const input = obj["input"];
      if (input !== undefined && !isJsonValue(input)) {
        throw new JsonRpcInvalidParamsError(`invalid ${field}.input: expected JSON value`);
      }
      const output = obj["output"];
      if (output !== undefined && !isJsonValue(output)) {
        throw new JsonRpcInvalidParamsError(`invalid ${field}.output: expected JSON value`);
      }
      return {
        type: "provider-tool",
        id,
        name,
        status,
        ...(label !== undefined ? { label } : {}),
        ...(input !== undefined ? { input } : {}),
        ...(output !== undefined ? { output } : {}),
      };
    }
    default:
      throw new JsonRpcInvalidParamsError(`invalid ${field}.type`);
  }
}

function parseStoredLlmMessage(raw: unknown, field: string): StoredLlmMessageArchiveEntry {
  const obj = requirePlainRecord(raw, field);
  const role = requireEnumField(obj, "role", CHAT_ROLES, `${field}.role`);
  const rawContent = obj["content"];
  let content: StoredLlmMessageArchiveEntry["content"];
  if (typeof rawContent === "string") {
    content = [{ type: "text", text: rawContent }];
  } else if (Array.isArray(rawContent)) {
    content = rawContent.map((part, partIndex) =>
      parseLlmContentPart(part, `${field}.content[${partIndex}]`),
    );
  } else {
    throw new JsonRpcInvalidParamsError(
      `invalid ${field}.content: expected string or content part array`,
    );
  }
  const toolCallId = optionalStringField(obj, "toolCallId", `${field}.toolCallId`);
  const toolCalls =
    obj["toolCalls"] !== undefined
      ? parseLlmToolCalls(obj["toolCalls"], `${field}.toolCalls`)
      : undefined;
  const providerState =
    obj["providerState"] !== undefined
      ? requireJsonObject(obj["providerState"], `${field}.providerState`)
      : undefined;
  return {
    role,
    content,
    ...(toolCallId !== undefined ? { toolCallId } : {}),
    ...(toolCalls !== undefined ? { toolCalls } : {}),
    ...(providerState !== undefined ? { providerState } : {}),
  };
}

function parseBackgroundTaskNotifications(
  raw: unknown,
  field: string,
): BackgroundTaskNotification[] {
  if (!Array.isArray(raw)) {
    throw new JsonRpcInvalidParamsError(`invalid ${field}: expected array`);
  }
  return raw.map((entry, index) => {
    const itemField = `${field}[${index}]`;
    const obj = requirePlainRecord(entry, itemField);
    const taskField = `${itemField}.task`;
    const taskObj = requirePlainRecord(obj["task"], taskField);
    if (taskObj["version"] !== 1) {
      throw new JsonRpcInvalidParamsError(`invalid ${taskField}.version: expected 1`);
    }
    const kind = taskObj["kind"];
    if (kind !== "execute") {
      throw new JsonRpcInvalidParamsError(`invalid ${taskField}.kind: expected "execute"`);
    }
    const ownerObj = requirePlainRecord(taskObj["owner"], `${taskField}.owner`);
    const owner = {
      id: requireStringField(ownerObj, "id", `${taskField}.owner.id`),
      pid: requireFiniteNumberField(ownerObj, "pid", `${taskField}.owner.pid`),
    };
    const parentTaskId = optionalStringField(taskObj, "parentTaskId", `${taskField}.parentTaskId`);
    const endedAtUnixMs = optionalFiniteNumberField(
      taskObj,
      "endedAtUnixMs",
      `${taskField}.endedAtUnixMs`,
    );
    const elapsedApproximate = optionalBooleanField(
      taskObj,
      "elapsedApproximate",
      `${taskField}.elapsedApproximate`,
    );
    const exitCode = optionalFiniteNumberField(taskObj, "exitCode", `${taskField}.exitCode`);
    const error = optionalStringField(taskObj, "error", `${taskField}.error`);
    const sessionId = optionalStringField(taskObj, "sessionId", `${taskField}.sessionId`);
    const sessionTranscript = optionalStringField(
      taskObj,
      "sessionTranscript",
      `${taskField}.sessionTranscript`,
    );
    const model = optionalStringField(taskObj, "model", `${taskField}.model`);
    const worktreePath = optionalStringField(taskObj, "worktreePath", `${taskField}.worktreePath`);
    const worktreeBranch = optionalStringField(
      taskObj,
      "worktreeBranch",
      `${taskField}.worktreeBranch`,
    );
    const finalOutputPreview = optionalStringField(
      taskObj,
      "finalOutputPreview",
      `${taskField}.finalOutputPreview`,
    );
    const terminalEventId = optionalStringField(
      taskObj,
      "terminalEventId",
      `${taskField}.terminalEventId`,
      { nonEmpty: true },
    );
    const notificationDelivered = optionalBooleanField(
      taskObj,
      "notificationDelivered",
      `${taskField}.notificationDelivered`,
    );
    const task = {
      version: 1 as const,
      id: requireStringField(taskObj, "id", `${taskField}.id`),
      runtimeId: requireStringField(taskObj, "runtimeId", `${taskField}.runtimeId`),
      toolCallId: requireStringField(taskObj, "toolCallId", `${taskField}.toolCallId`),
      kind: "execute" as const,
      input: requireStringField(taskObj, "input", `${taskField}.input`),
      argumentsJson: requireStringField(taskObj, "argumentsJson", `${taskField}.argumentsJson`),
      owner,
      ownerSessionId: requireStringField(taskObj, "ownerSessionId", `${taskField}.ownerSessionId`),
      status: requireEnumField(taskObj, "status", BACKGROUND_TASK_STATUSES, `${taskField}.status`),
      background: requireBooleanField(taskObj, "background", `${taskField}.background`),
      outputPath: requireStringField(taskObj, "outputPath", `${taskField}.outputPath`),
      startedAtUnixMs: requireFiniteNumberField(
        taskObj,
        "startedAtUnixMs",
        `${taskField}.startedAtUnixMs`,
      ),
      updatedAtUnixMs: requireFiniteNumberField(
        taskObj,
        "updatedAtUnixMs",
        `${taskField}.updatedAtUnixMs`,
      ),
      elapsedMs: requireFiniteNumberField(taskObj, "elapsedMs", `${taskField}.elapsedMs`),
      ...(terminalEventId !== undefined ? { terminalEventId } : {}),
      ...(parentTaskId !== undefined ? { parentTaskId } : {}),
      ...(endedAtUnixMs !== undefined ? { endedAtUnixMs } : {}),
      ...(elapsedApproximate !== undefined ? { elapsedApproximate } : {}),
      ...(exitCode !== undefined ? { exitCode } : {}),
      ...(error !== undefined ? { error } : {}),
      ...(sessionId !== undefined ? { sessionId } : {}),
      ...(sessionTranscript !== undefined ? { sessionTranscript } : {}),
      ...(model !== undefined ? { model } : {}),
      ...(worktreePath !== undefined ? { worktreePath } : {}),
      ...(worktreeBranch !== undefined ? { worktreeBranch } : {}),
      ...(finalOutputPreview !== undefined ? { finalOutputPreview } : {}),
      ...(notificationDelivered !== undefined ? { notificationDelivered } : {}),
    };
    const content = requireStringField(obj, "content", `${itemField}.content`);
    const restored = requireBooleanField(obj, "restored", `${itemField}.restored`);
    let output: BackgroundTaskNotification["output"];
    if (obj["output"] !== undefined) {
      const outObj = requirePlainRecord(obj["output"], `${itemField}.output`);
      output = {
        text: requireStringField(outObj, "text", `${itemField}.output.text`),
        truncated: requireBooleanField(outObj, "truncated", `${itemField}.output.truncated`),
      };
    }
    const outputError = optionalStringField(obj, "outputError", `${itemField}.outputError`);
    return {
      task,
      content,
      restored,
      ...(output !== undefined ? { output } : {}),
      ...(outputError !== undefined ? { outputError } : {}),
    };
  });
}

function parseSubagentSessionArchiveEntries(
  raw: unknown,
  field: string,
): SubagentSessionArchiveEntry[] {
  if (!Array.isArray(raw)) {
    throw new JsonRpcInvalidParamsError(`invalid ${field}: expected array`);
  }
  return raw.map((entry, index) => {
    const itemField = `${field}[${index}]`;
    const obj = requirePlainRecord(entry, itemField);
    const summaryObj = requirePlainRecord(obj["summary"], `${itemField}.summary`);
    const completedAtUnixMs = optionalFiniteNumberField(
      summaryObj,
      "completedAtUnixMs",
      `${itemField}.summary.completedAtUnixMs`,
      { nullable: true },
    );
    const latestMessage = optionalStringField(
      summaryObj,
      "latestMessage",
      `${itemField}.summary.latestMessage`,
      { nullable: true },
    );
    const finalOutput = optionalStringField(
      summaryObj,
      "finalOutput",
      `${itemField}.summary.finalOutput`,
      { nullable: true },
    );
    const error = optionalStringField(summaryObj, "error", `${itemField}.summary.error`, {
      nullable: true,
    });
    const worktreePath = optionalStringField(
      summaryObj,
      "worktreePath",
      `${itemField}.summary.worktreePath`,
      { nullable: true },
    );
    const worktreeBranch = optionalStringField(
      summaryObj,
      "worktreeBranch",
      `${itemField}.summary.worktreeBranch`,
      { nullable: true },
    );
    const summary = {
      sessionId: requireStringField(summaryObj, "sessionId", `${itemField}.summary.sessionId`, {
        nonEmpty: true,
      }),
      parentToolCallId: requireStringField(
        summaryObj,
        "parentToolCallId",
        `${itemField}.summary.parentToolCallId`,
      ),
      title: requireStringField(summaryObj, "title", `${itemField}.summary.title`),
      status: requireEnumField(
        summaryObj,
        "status",
        SUBAGENT_STATUSES,
        `${itemField}.summary.status`,
      ),
      startedAtUnixMs: requireFiniteNumberField(
        summaryObj,
        "startedAtUnixMs",
        `${itemField}.summary.startedAtUnixMs`,
      ),
      updatedAtUnixMs: requireFiniteNumberField(
        summaryObj,
        "updatedAtUnixMs",
        `${itemField}.summary.updatedAtUnixMs`,
      ),
      ...(completedAtUnixMs !== undefined ? { completedAtUnixMs } : {}),
      ...(latestMessage !== undefined ? { latestMessage } : {}),
      ...(finalOutput !== undefined ? { finalOutput } : {}),
      ...(error !== undefined ? { error } : {}),
      ...(worktreePath !== undefined ? { worktreePath } : {}),
      ...(worktreeBranch !== undefined ? { worktreeBranch } : {}),
    };
    const rawHistory = obj["llmHistory"];
    if (!Array.isArray(rawHistory)) {
      throw new JsonRpcInvalidParamsError(`invalid ${itemField}.llmHistory: expected array`);
    }
    const llmHistory = rawHistory.map((msg, msgIndex) =>
      parseStoredLlmMessage(msg, `${itemField}.llmHistory[${msgIndex}]`),
    );
    const backgroundTaskNotifications =
      obj["backgroundTaskNotifications"] !== undefined
        ? parseBackgroundTaskNotifications(
            obj["backgroundTaskNotifications"],
            `${itemField}.backgroundTaskNotifications`,
          )
        : undefined;
    return {
      summary,
      llmHistory,
      ...(backgroundTaskNotifications !== undefined ? { backgroundTaskNotifications } : {}),
    };
  });
}

export type ChatArchiveWithOptionalTimeline = ChatArchive & {
  desktopMessageTimeline?: unknown[];
};

export function parseChatArchive(raw: unknown, field = "archive"): ChatArchiveWithOptionalTimeline {
  if (!isPlainRecord(raw)) {
    throw new JsonRpcInvalidParamsError(`missing ${field}`);
  }
  const rawHistory = raw["llmHistory"];
  if (!Array.isArray(rawHistory)) {
    throw new JsonRpcInvalidParamsError(`missing ${field}`);
  }
  const llmHistory = rawHistory.map((msg, index) =>
    parseStoredLlmMessage(msg, `${field}.llmHistory[${index}]`),
  );
  const messages = parseArchiveMessages(raw["messages"], `${field}.messages`);
  const assistantAux = parseArchiveAssistantAux(raw["assistantAux"], `${field}.assistantAux`);
  const subagentSessions =
    raw["subagentSessions"] !== undefined
      ? parseSubagentSessionArchiveEntries(raw["subagentSessions"], `${field}.subagentSessions`)
      : undefined;
  const backgroundTaskNotifications =
    raw["backgroundTaskNotifications"] !== undefined
      ? parseBackgroundTaskNotifications(
          raw["backgroundTaskNotifications"],
          `${field}.backgroundTaskNotifications`,
        )
      : undefined;
  const loopEnabled = optionalBooleanField(raw, "loopEnabled", `${field}.loopEnabled`);
  const approvalLevel = optionalEnumField(
    raw,
    "approvalLevel",
    APPROVAL_LEVELS,
    `${field}.approvalLevel`,
  );
  let nestedAgentsSeen: Record<string, string> | undefined;
  if (raw["nestedAgentsSeen"] !== undefined) {
    const seenObj = requirePlainRecord(raw["nestedAgentsSeen"], `${field}.nestedAgentsSeen`);
    nestedAgentsSeen = {};
    for (const [k, v] of Object.entries(seenObj)) {
      assertSafeRecordKey(k, `${field}.nestedAgentsSeen.${k}`);
      if (typeof v !== "string") {
        throw new JsonRpcInvalidParamsError(
          `invalid ${field}.nestedAgentsSeen.${k}: expected string`,
        );
      }
      nestedAgentsSeen[k] = v;
    }
  }
  const rawTimeline = raw["desktopMessageTimeline"];
  if (rawTimeline !== undefined && !Array.isArray(rawTimeline)) {
    throw new JsonRpcInvalidParamsError("desktop timeline must be an array");
  }
  return {
    messages,
    assistantAux,
    llmHistory,
    ...(subagentSessions !== undefined ? { subagentSessions } : {}),
    ...(backgroundTaskNotifications !== undefined ? { backgroundTaskNotifications } : {}),
    ...(loopEnabled !== undefined ? { loopEnabled } : {}),
    ...(approvalLevel !== undefined ? { approvalLevel } : {}),
    ...(nestedAgentsSeen !== undefined ? { nestedAgentsSeen } : {}),
    ...(rawTimeline !== undefined ? { desktopMessageTimeline: rawTimeline } : {}),
  };
}

function assertConversationMessageSnapshot(
  value: unknown,
  field: string,
): asserts value is ConversationMessageSnapshot {
  const obj = requirePlainRecord(value, field);
  requireFiniteNumberField(obj, "id", `${field}.id`);
  requireEnumField(obj, "role", ["user", "assistant"] as const, `${field}.role`);
  requireStringField(obj, "content", `${field}.content`);
  requireBooleanField(obj, "pending", `${field}.pending`);
  if (obj["tool"] !== undefined) {
    const toolObj = requirePlainRecord(obj["tool"], `${field}.tool`);
    requireStringField(toolObj, "toolName", `${field}.tool.toolName`);
    requireEnumField(
      toolObj,
      "phase",
      ["preview", "pending-approval", "running", "succeeded", "failed"] as const,
      `${field}.tool.phase`,
    );
  }
  if (obj["aux"] !== undefined) {
    const auxObj = requirePlainRecord(obj["aux"], `${field}.aux`);
    optionalStringField(auxObj, "thinking", `${field}.aux.thinking`);
    optionalStringField(auxObj, "compaction", `${field}.aux.compaction`);
    optionalStringField(auxObj, "finishTaskNotice", `${field}.aux.finishTaskNotice`);
    optionalBooleanField(auxObj, "turnError", `${field}.aux.turnError`);
    if (auxObj["turnErrorDetail"] !== undefined) {
      const detailObj = requirePlainRecord(
        auxObj["turnErrorDetail"],
        `${field}.aux.turnErrorDetail`,
      );
      optionalStringField(detailObj, "code", `${field}.aux.turnErrorDetail.code`);
      optionalFiniteNumberField(detailObj, "status", `${field}.aux.turnErrorDetail.status`);
      optionalStringField(detailObj, "param", `${field}.aux.turnErrorDetail.param`);
      optionalStringField(detailObj, "requestId", `${field}.aux.turnErrorDetail.requestId`);
      optionalStringField(detailObj, "providerId", `${field}.aux.turnErrorDetail.providerId`);
    }
    if (auxObj["turnErrorRetry"] !== undefined) {
      const retryObj = requirePlainRecord(auxObj["turnErrorRetry"], `${field}.aux.turnErrorRetry`);
      requireFiniteNumberField(retryObj, "attempt", `${field}.aux.turnErrorRetry.attempt`);
      requireFiniteNumberField(retryObj, "maxAttempts", `${field}.aux.turnErrorRetry.maxAttempts`);
    }
  }
  if (obj["localFileAttachments"] !== undefined && !Array.isArray(obj["localFileAttachments"])) {
    throw new JsonRpcInvalidParamsError(`invalid ${field}.localFileAttachments: expected array`);
  }
}

export function parseConversationMessageSnapshots(
  raw: unknown,
  field = "desktopMessages",
): ConversationMessageSnapshot[] {
  if (!Array.isArray(raw)) {
    throw new JsonRpcInvalidParamsError(`invalid ${field}: expected array`);
  }
  const out: ConversationMessageSnapshot[] = [];
  for (const [index, entry] of raw.entries()) {
    assertConversationMessageSnapshot(entry, `${field}[${index}]`);
    out.push(entry);
  }
  return out;
}

function parseCredentialChannelsRecord(
  raw: unknown,
  field: string,
): Record<string, ProviderCredentialChannel> {
  const obj = requirePlainRecord(raw, field);
  const out: Record<string, ProviderCredentialChannel> = {};
  for (const [slot, entry] of Object.entries(obj)) {
    const slotField = `${field}.${slot}`;
    assertSafeRecordKey(slot, slotField);
    const channelObj = requirePlainRecord(entry, slotField);
    const val = optionalStringField(channelObj, "value", `${slotField}.value`);
    const env = optionalStringField(channelObj, "env", `${slotField}.env`);
    let keyring: { service: string; account: string } | undefined;
    if (channelObj["keyring"] !== undefined) {
      const keyringObj = requirePlainRecord(channelObj["keyring"], `${slotField}.keyring`);
      keyring = {
        service: requireStringField(keyringObj, "service", `${slotField}.keyring.service`, {
          nonEmpty: true,
        }),
        account: requireStringField(keyringObj, "account", `${slotField}.keyring.account`, {
          nonEmpty: true,
        }),
      };
    }
    out[slot] = {
      ...(val !== undefined ? { value: val } : {}),
      ...(env !== undefined ? { env } : {}),
      ...(keyring !== undefined ? { keyring } : {}),
    };
  }
  return out;
}

function parseProviderManualModelEntries(raw: unknown, field: string): ProviderManualModelEntry[] {
  if (!Array.isArray(raw)) {
    throw new JsonRpcInvalidParamsError(`invalid ${field}: expected array`);
  }
  return raw.map((entry, index) => {
    const itemField = `${field}[${index}]`;
    const obj = requirePlainRecord(entry, itemField);
    for (const key of Object.keys(obj)) {
      if (key !== "name" && key !== "profile") {
        throw new JsonRpcInvalidParamsError(`unknown key ${itemField}.${key}`);
      }
    }
    const name = requireStringField(obj, "name", `${itemField}.name`, { nonEmpty: true });
    let profile: ProviderManualModelEntry["profile"];
    if (obj["profile"] !== undefined) {
      try {
        profile = validateModelProfileOverride(obj["profile"], `${itemField}.profile`);
      } catch (error) {
        if (error instanceof SpiritConfigSchemaError) {
          throw new JsonRpcInvalidParamsError(error.message);
        }
        throw error;
      }
    }
    return {
      name,
      ...(profile !== undefined ? { profile } : {}),
    };
  });
}

export function parseConnectProviderInstanceRequest(
  params: Record<string, unknown>,
): ConnectProviderInstanceRequest {
  const extensionId = requireStringField(params, "extensionId", "extensionId", {
    nonEmpty: true,
    trim: true,
  });
  const providerId = requireStringField(params, "providerId", "providerId", {
    nonEmpty: true,
    trim: true,
  });
  const instanceId = optionalStringField(params, "instanceId", "instanceId", {
    nonEmpty: true,
    trim: true,
  });
  const requestedSlug = optionalStringField(params, "requestedSlug", "requestedSlug", {
    nonEmpty: true,
    trim: true,
  });
  const label = optionalStringField(params, "label", "label");
  const enabled = optionalBooleanField(params, "enabled", "enabled");
  const config =
    params["config"] !== undefined ? requireJsonObject(params["config"], "config") : undefined;
  let credentials: Record<string, string> | undefined;
  if (params["credentials"] !== undefined) {
    const rawCreds = requirePlainRecord(params["credentials"], "credentials");
    credentials = {};
    for (const [slot, value] of Object.entries(rawCreds)) {
      assertSafeRecordKey(slot, `credentials.${slot}`);
      if (typeof value !== "string") {
        throw new JsonRpcInvalidParamsError(`invalid credentials.${slot}: expected string`);
      }
      credentials[slot] = value;
    }
  }
  const credentialChannels =
    params["credentialChannels"] !== undefined
      ? parseCredentialChannelsRecord(params["credentialChannels"], "credentialChannels")
      : undefined;
  const manualModels =
    params["manualModels"] !== undefined
      ? parseProviderManualModelEntries(params["manualModels"], "manualModels")
      : undefined;
  let setActiveModel: ModelRef | boolean | undefined;
  if (params["setActiveModel"] !== undefined) {
    if (typeof params["setActiveModel"] === "boolean") {
      setActiveModel = params["setActiveModel"];
    } else {
      setActiveModel = parseModelRefValue(params["setActiveModel"], "setActiveModel");
    }
  }
  const skipTestConnection = optionalBooleanField(
    params,
    "skipTestConnection",
    "skipTestConnection",
  );
  const primeCatalog = optionalBooleanField(params, "primeCatalog", "primeCatalog");
  return {
    extensionId,
    providerId,
    ...(instanceId !== undefined ? { instanceId } : {}),
    ...(requestedSlug !== undefined ? { requestedSlug } : {}),
    ...(label !== undefined ? { label } : {}),
    ...(enabled !== undefined ? { enabled } : {}),
    ...(config !== undefined ? { config } : {}),
    ...(credentials !== undefined ? { credentials } : {}),
    ...(credentialChannels !== undefined ? { credentialChannels } : {}),
    ...(manualModels !== undefined ? { manualModels } : {}),
    ...(setActiveModel !== undefined ? { setActiveModel } : {}),
    ...(skipTestConnection !== undefined ? { skipTestConnection } : {}),
    ...(primeCatalog !== undefined ? { primeCatalog } : {}),
  };
}

export function parseUpdateProviderInstanceRequest(
  params: Record<string, unknown>,
): UpdateProviderInstanceRequest {
  const instanceId = requireStringField(params, "instanceId", "instanceId", {
    nonEmpty: true,
    trim: true,
  });
  let label: string | null | undefined;
  if (params["label"] === null) {
    label = null;
  } else if (params["label"] !== undefined) {
    label = requireStringField(params, "label", "label");
  }
  const enabled = optionalBooleanField(params, "enabled", "enabled");
  const config =
    params["config"] !== undefined ? requireJsonObject(params["config"], "config") : undefined;
  let credentials: Record<string, string | null> | undefined;
  if (params["credentials"] !== undefined) {
    const rawCreds = requirePlainRecord(params["credentials"], "credentials");
    credentials = {};
    for (const [slot, value] of Object.entries(rawCreds)) {
      assertSafeRecordKey(slot, `credentials.${slot}`);
      if (value !== null && typeof value !== "string") {
        throw new JsonRpcInvalidParamsError(`invalid credentials.${slot}: expected string or null`);
      }
      credentials[slot] = value;
    }
  }
  let credentialChannels: Record<string, ProviderCredentialChannel> | null | undefined;
  if (params["credentialChannels"] === null) {
    credentialChannels = null;
  } else if (params["credentialChannels"] !== undefined) {
    credentialChannels = parseCredentialChannelsRecord(
      params["credentialChannels"],
      "credentialChannels",
    );
  }
  let manualModels: ProviderManualModelEntry[] | null | undefined;
  if (params["manualModels"] === null) {
    manualModels = null;
  } else if (params["manualModels"] !== undefined) {
    manualModels = parseProviderManualModelEntries(params["manualModels"], "manualModels");
  }
  return {
    instanceId,
    ...(label !== undefined ? { label } : {}),
    ...(enabled !== undefined ? { enabled } : {}),
    ...(config !== undefined ? { config } : {}),
    ...(credentials !== undefined ? { credentials } : {}),
    ...(credentialChannels !== undefined ? { credentialChannels } : {}),
    ...(manualModels !== undefined ? { manualModels } : {}),
  };
}

export function parseDisconnectProviderInstanceRequest(
  params: Record<string, unknown>,
): DisconnectProviderInstanceRequest {
  const instanceId = requireStringField(params, "instanceId", "instanceId", {
    nonEmpty: true,
    trim: true,
  });
  let extraCredentialSlots: string[] | undefined;
  if (params["extraCredentialSlots"] !== undefined) {
    const rawSlots = params["extraCredentialSlots"];
    if (!Array.isArray(rawSlots)) {
      throw new JsonRpcInvalidParamsError("invalid extraCredentialSlots: expected array");
    }
    extraCredentialSlots = rawSlots.map((slot, index) => {
      if (typeof slot !== "string" || !slot.trim()) {
        throw new JsonRpcInvalidParamsError(
          `invalid extraCredentialSlots[${index}]: expected non-empty string`,
        );
      }
      return slot;
    });
  }
  return {
    instanceId,
    ...(extraCredentialSlots !== undefined ? { extraCredentialSlots } : {}),
  };
}

export function parseAddManualModelsRequest(
  params: Record<string, unknown>,
): AddManualModelsToInstanceRequest {
  const instanceId = requireStringField(params, "instanceId", "instanceId", {
    nonEmpty: true,
    trim: true,
  });
  const models = parseProviderManualModelEntries(params["models"], "models");
  let setActiveModel: ModelRef | boolean | undefined;
  if (params["setActiveModel"] !== undefined) {
    if (typeof params["setActiveModel"] === "boolean") {
      setActiveModel = params["setActiveModel"];
    } else {
      setActiveModel = parseModelRefValue(params["setActiveModel"], "setActiveModel");
    }
  }
  return {
    instanceId,
    models,
    ...(setActiveModel !== undefined ? { setActiveModel } : {}),
  };
}

function parseWebViewState(raw: unknown, field: string): DesktopExtensionWebViewState {
  const obj = requirePlainRecord(raw, field);
  const viewId = requireStringField(obj, "viewId", `${field}.viewId`);
  const url = requireStringField(obj, "url", `${field}.url`);
  const title = requireStringField(obj, "title", `${field}.title`);
  const isLoading = requireBooleanField(obj, "isLoading", `${field}.isLoading`);
  const canGoBack = requireBooleanField(obj, "canGoBack", `${field}.canGoBack`);
  const canGoForward = requireBooleanField(obj, "canGoForward", `${field}.canGoForward`);
  const error = optionalStringField(obj, "error", `${field}.error`);
  return {
    viewId,
    url,
    title,
    isLoading,
    canGoBack,
    canGoForward,
    ...(error !== undefined ? { error } : {}),
  };
}

function parseWebViewListing(raw: unknown, field: string): DesktopExtensionWebViewListing {
  const obj = requirePlainRecord(raw, field);
  return {
    viewId: requireStringField(obj, "viewId", `${field}.viewId`),
    contributionId: requireStringField(obj, "contributionId", `${field}.contributionId`),
    instanceId: requireStringField(obj, "instanceId", `${field}.instanceId`),
    windowId: requireStringField(obj, "windowId", `${field}.windowId`),
    state: parseWebViewState(obj["state"], `${field}.state`),
  };
}

function parseWebViewChange(raw: unknown, field: string): DesktopExtensionWebViewChange {
  const obj = requirePlainRecord(raw, field);
  return {
    kind: requireEnumField(obj, "kind", WEBVIEW_CHANGE_KINDS, `${field}.kind`),
    view: parseWebViewListing(obj["view"], `${field}.view`),
  };
}

function parseWebViewDownloads(raw: unknown, field: string): DesktopExtensionWebViewDownload[] {
  if (!Array.isArray(raw)) {
    throw new JsonRpcInvalidParamsError(`invalid ${field}: expected array`);
  }
  return raw.map((entry, index) => {
    const itemField = `${field}[${index}]`;
    const obj = requirePlainRecord(entry, itemField);
    return {
      id: requireStringField(obj, "id", `${itemField}.id`),
      url: requireStringField(obj, "url", `${itemField}.url`),
      filename: requireStringField(obj, "filename", `${itemField}.filename`),
      path: requireStringField(obj, "path", `${itemField}.path`),
      mimeType: requireStringField(obj, "mimeType", `${itemField}.mimeType`),
      state: requireEnumField(obj, "state", WEBVIEW_DOWNLOAD_STATES, `${itemField}.state`),
      receivedBytes: requireFiniteNumberField(obj, "receivedBytes", `${itemField}.receivedBytes`),
      totalBytes: requireFiniteNumberField(obj, "totalBytes", `${itemField}.totalBytes`),
      startedAtMs: requireFiniteNumberField(obj, "startedAtMs", `${itemField}.startedAtMs`),
    };
  });
}

export function parseExtensionHostReplyParams(
  params: Record<string, unknown>,
): ExtensionHostReplyParams {
  const callId = params["callId"];
  if (typeof callId !== "string" || !callId.trim()) {
    throw new JsonRpcInvalidParamsError("missing callId");
  }
  const ok = params["ok"];
  if (typeof ok !== "boolean") {
    throw new JsonRpcInvalidParamsError("missing ok");
  }
  let error: ExtensionHostReplyParams["error"];
  if (params["error"] !== undefined) {
    const errObj = requirePlainRecord(params["error"], "error");
    const message = requireStringField(errObj, "message", "error.message");
    const code = optionalStringField(errObj, "code", "error.code");
    let domainError: NonNullable<ExtensionHostReplyParams["error"]>["domainError"];
    if (errObj["domainError"] !== undefined) {
      const deObj = requirePlainRecord(errObj["domainError"], "error.domainError");
      const deCode = requireStringField(deObj, "code", "error.domainError.code", {
        nonEmpty: true,
      });
      const deParams =
        deObj["params"] !== undefined
          ? requirePlainRecord(deObj["params"], "error.domainError.params")
          : undefined;
      domainError = {
        code: deCode,
        ...(deParams !== undefined ? { params: deParams } : {}),
      };
    }
    error = {
      message,
      ...(code !== undefined ? { code } : {}),
      ...(domainError !== undefined ? { domainError } : {}),
    };
  }
  return {
    callId,
    ok,
    ...("result" in params ? { result: params["result"] } : {}),
    ...(error !== undefined ? { error } : {}),
  };
}

export function parseExtensionHostClientEvent(
  params: Record<string, unknown>,
): ExtensionHostClientEvent {
  const kind = params["kind"];
  if (typeof kind !== "string" || !kind.trim()) {
    throw new JsonRpcInvalidParamsError("missing event kind");
  }
  switch (kind) {
    case "view.result":
      return {
        kind: "view.result",
        requestId: requireStringField(params, "requestId", "requestId", { nonEmpty: true }),
        ...("result" in params ? { result: params["result"] } : {}),
      };
    case "webViews.change":
      return {
        kind: "webViews.change",
        subscriptionId: requireStringField(params, "subscriptionId", "subscriptionId", {
          nonEmpty: true,
        }),
        change: parseWebViewChange(params["change"], "change"),
      };
    case "webViews.debugger.event":
      return {
        kind: "webViews.debugger.event",
        debuggerId: requireStringField(params, "debuggerId", "debuggerId", { nonEmpty: true }),
        method: requireStringField(params, "method", "method", { nonEmpty: true }),
        ...("params" in params ? { params: params["params"] } : {}),
      };
    case "webViews.debugger.detach":
      return {
        kind: "webViews.debugger.detach",
        debuggerId: requireStringField(params, "debuggerId", "debuggerId", { nonEmpty: true }),
        reason: requireStringField(params, "reason", "reason"),
      };
    case "webViews.debugger.downloads":
      return {
        kind: "webViews.debugger.downloads",
        debuggerId: requireStringField(params, "debuggerId", "debuggerId", { nonEmpty: true }),
        downloads: parseWebViewDownloads(params["downloads"], "downloads"),
      };
    default:
      throw new JsonRpcInvalidParamsError(`invalid event kind: ${kind}`);
  }
}

export function parseHostExtensionWebViewEvent(
  raw: unknown,
  field = "event",
): HostExtensionWebViewEvent {
  const obj = requirePlainRecord(raw, field);
  return {
    extensionId: requireStringField(obj, "extensionId", `${field}.extensionId`, {
      nonEmpty: true,
      trim: true,
    }),
    contributionId: requireStringField(obj, "contributionId", `${field}.contributionId`, {
      nonEmpty: true,
      trim: true,
    }),
    instanceId: requireStringField(obj, "instanceId", `${field}.instanceId`, {
      nonEmpty: true,
      trim: true,
    }),
    state: parseWebViewState(obj["state"], `${field}.state`),
  };
}

export function parseHostExtensionEvent(raw: unknown, field = "event"): HostExtensionEvent {
  const obj = requirePlainRecord(raw, field);
  const type = requireStringField(obj, "type", `${field}.type`, { nonEmpty: true });
  if (!ACTIVATION_EVENT_SET.has(type)) {
    throw new JsonRpcInvalidParamsError(`invalid ${field}.type: ${type}`);
  }
  let detail: Record<string, unknown> | undefined;
  if (obj["detail"] !== undefined) {
    detail = requirePlainRecord(obj["detail"], `${field}.detail`);
  }
  return {
    type: type as HostExtensionActivationEventName,
    ...(detail !== undefined ? { detail } : {}),
  };
}

export function parseAutomationTriggerPollTargets(
  raw: unknown,
  field = "triggers",
): AutomationTriggerPollTarget[] {
  if (raw === undefined || raw === null) {
    return [];
  }
  if (!Array.isArray(raw)) {
    throw new JsonRpcInvalidParamsError(`invalid ${field}: expected array`);
  }
  return raw.map((entry, index) => {
    const itemField = `${field}[${index}]`;
    const obj = requirePlainRecord(entry, itemField);
    const automationId = requireStringField(obj, "automationId", `${itemField}.automationId`, {
      nonEmpty: true,
    });
    const config = requireJsonObject(obj["config"], `${itemField}.config`);
    const state =
      obj["state"] !== undefined
        ? requireJsonObject(obj["state"], `${itemField}.state`)
        : undefined;
    return {
      automationId,
      config,
      ...(state !== undefined ? { state } : {}),
    };
  });
}

export function parseSaveHookEntryRequest(raw: unknown, field = "request"): SaveHookEntryRequest {
  const obj = requirePlainRecord(raw, field);
  const scope = requireEnumField(obj, "scope", HOOK_SCOPES, `${field}.scope`);
  const eventRaw = requireStringField(obj, "event", `${field}.event`, { nonEmpty: true });
  if (!HOOK_EVENT_SET.has(eventRaw)) {
    throw new JsonRpcInvalidParamsError(`invalid ${field}.event: ${eventRaw}`);
  }
  const command = requireStringField(obj, "command", `${field}.command`, { nonEmpty: true });
  const timeout = optionalFiniteNumberField(obj, "timeout", `${field}.timeout`);
  if (timeout !== undefined && timeout <= 0) {
    throw new JsonRpcInvalidParamsError(`invalid ${field}.timeout: expected positive number`);
  }
  const failClosed = optionalBooleanField(obj, "failClosed", `${field}.failClosed`);
  const matcher = optionalStringField(obj, "matcher", `${field}.matcher`);
  return {
    scope,
    event: eventRaw as HookEventName,
    command,
    ...(timeout !== undefined ? { timeout } : {}),
    ...(failClosed !== undefined ? { failClosed } : {}),
    ...(matcher !== undefined ? { matcher } : {}),
  };
}

function parseEnabledToggle(raw: unknown, field: string): { enabled?: boolean } {
  const obj = requirePlainRecord(raw, field);
  const enabled = optionalBooleanField(obj, "enabled", `${field}.enabled`);
  return enabled !== undefined ? { enabled } : {};
}

function parseAgentsConfigUpdate(raw: unknown, field: string): DesktopAgentsConfigUpdate {
  const obj = requirePlainRecord(raw, field);
  const lsp = obj["lsp"] !== undefined ? parseEnabledToggle(obj["lsp"], `${field}.lsp`) : undefined;
  const codeCompletion =
    obj["codeCompletion"] !== undefined
      ? parseEnabledToggle(obj["codeCompletion"], `${field}.codeCompletion`)
      : undefined;
  const providerTools =
    obj["providerTools"] !== undefined
      ? parseEnabledToggle(obj["providerTools"], `${field}.providerTools`)
      : undefined;
  const webFetch =
    obj["webFetch"] !== undefined
      ? parseEnabledToggle(obj["webFetch"], `${field}.webFetch`)
      : undefined;
  let attribution: DesktopAgentsConfigUpdate["attribution"];
  if (obj["attribution"] !== undefined) {
    const attrObj = requirePlainRecord(obj["attribution"], `${field}.attribution`);
    const commit =
      attrObj["commit"] !== undefined
        ? parseEnabledToggle(attrObj["commit"], `${field}.attribution.commit`)
        : undefined;
    const pr =
      attrObj["pr"] !== undefined
        ? parseEnabledToggle(attrObj["pr"], `${field}.attribution.pr`)
        : undefined;
    attribution = {
      ...(commit !== undefined ? { commit } : {}),
      ...(pr !== undefined ? { pr } : {}),
    };
  }
  return {
    ...(lsp !== undefined ? { lsp } : {}),
    ...(codeCompletion !== undefined ? { codeCompletion } : {}),
    ...(attribution !== undefined ? { attribution } : {}),
    ...(providerTools !== undefined ? { providerTools } : {}),
    ...(webFetch !== undefined ? { webFetch } : {}),
  };
}

function parseWebHostConfigUpdate(raw: unknown, field: string): DesktopWebHostConfigUpdate {
  const obj = requirePlainRecord(raw, field);
  const enabled = optionalBooleanField(obj, "enabled", `${field}.enabled`);
  const host = optionalStringField(obj, "host", `${field}.host`);
  const port = optionalFiniteNumberField(obj, "port", `${field}.port`);
  if (port !== undefined && (!Number.isInteger(port) || port < 0 || port > 65535)) {
    throw new JsonRpcInvalidParamsError(`invalid ${field}.port: expected integer 0..65535`);
  }
  return {
    ...(enabled !== undefined ? { enabled } : {}),
    ...(host !== undefined ? { host } : {}),
    ...(port !== undefined ? { port } : {}),
  };
}

function parseDreamConfigUpdate(raw: unknown, field: string): DesktopDreamConfigUpdate {
  const obj = requirePlainRecord(raw, field);
  const enabled = optionalBooleanField(obj, "enabled", `${field}.enabled`);
  const collectorModel =
    obj["collectorModel"] !== undefined
      ? parseModelRefValue(obj["collectorModel"], `${field}.collectorModel`, { allowEmpty: true })
      : undefined;
  const clearCollectorModel = optionalBooleanField(
    obj,
    "clearCollectorModel",
    `${field}.clearCollectorModel`,
  );
  const debugMode = optionalBooleanField(obj, "debugMode", `${field}.debugMode`);
  return {
    ...(enabled !== undefined ? { enabled } : {}),
    ...(collectorModel !== undefined ? { collectorModel } : {}),
    ...(clearCollectorModel !== undefined ? { clearCollectorModel } : {}),
    ...(debugMode !== undefined ? { debugMode } : {}),
  };
}

export function parseUpdateConfigRequest(raw: unknown, field = "request"): UpdateConfigRequest {
  const obj = requirePlainRecord(raw, field);
  const activeModel = parseModelRefValue(obj["activeModel"], `${field}.activeModel`, {
    allowEmpty: true,
  });
  const imageGenerationModel =
    obj["imageGenerationModel"] !== undefined
      ? parseModelRefValue(obj["imageGenerationModel"], `${field}.imageGenerationModel`, {
          allowEmpty: true,
        })
      : undefined;
  const videoGenerationModel =
    obj["videoGenerationModel"] !== undefined
      ? parseModelRefValue(obj["videoGenerationModel"], `${field}.videoGenerationModel`, {
          allowEmpty: true,
        })
      : undefined;
  const secondaryLanguageModel =
    obj["secondaryLanguageModel"] !== undefined
      ? parseModelRefValue(obj["secondaryLanguageModel"], `${field}.secondaryLanguageModel`, {
          allowEmpty: true,
        })
      : undefined;
  const reasoningEffort = optionalEnumField(
    obj,
    "reasoningEffort",
    EFFORT_TOKENS,
    `${field}.reasoningEffort`,
  );
  const effort = optionalEnumField(obj, "effort", EFFORT_TOKENS, `${field}.effort`);
  const reasoningMode = optionalStringField(obj, "reasoningMode", `${field}.reasoningMode`);
  const thinkingEnabled = optionalBooleanField(obj, "thinkingEnabled", `${field}.thinkingEnabled`);
  let serviceTier: string | null | undefined;
  if (obj["serviceTier"] === null) {
    serviceTier = null;
  } else if (obj["serviceTier"] !== undefined) {
    serviceTier = requireStringField(obj, "serviceTier", `${field}.serviceTier`);
  }
  const uiLocale = optionalStringField(obj, "uiLocale", `${field}.uiLocale`);
  const translucency = optionalEnumField(
    obj,
    "translucency",
    TRANSLUCENCY_PREFERENCES,
    `${field}.translucency`,
  );
  const systemNotifications = optionalBooleanField(
    obj,
    "systemNotifications",
    `${field}.systemNotifications`,
  );
  const trayIcon = optionalBooleanField(obj, "trayIcon", `${field}.trayIcon`);
  const onboardingCompleted = optionalBooleanField(
    obj,
    "onboardingCompleted",
    `${field}.onboardingCompleted`,
  );
  const agentMode = optionalEnumField(obj, "agentMode", AGENT_MODES, `${field}.agentMode`);
  const webHost =
    obj["webHost"] !== undefined
      ? parseWebHostConfigUpdate(obj["webHost"], `${field}.webHost`)
      : undefined;
  const dreams =
    obj["dreams"] !== undefined
      ? parseDreamConfigUpdate(obj["dreams"], `${field}.dreams`)
      : undefined;
  const agents =
    obj["agents"] !== undefined
      ? parseAgentsConfigUpdate(obj["agents"], `${field}.agents`)
      : undefined;

  return {
    activeModel,
    ...(imageGenerationModel !== undefined ? { imageGenerationModel } : {}),
    ...(videoGenerationModel !== undefined ? { videoGenerationModel } : {}),
    ...(secondaryLanguageModel !== undefined ? { secondaryLanguageModel } : {}),
    ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
    ...(effort !== undefined ? { effort } : {}),
    ...(reasoningMode !== undefined ? { reasoningMode } : {}),
    ...(thinkingEnabled !== undefined ? { thinkingEnabled } : {}),
    ...(serviceTier !== undefined ? { serviceTier } : {}),
    ...(uiLocale !== undefined ? { uiLocale } : {}),
    ...(translucency !== undefined ? { translucency } : {}),
    ...(systemNotifications !== undefined ? { systemNotifications } : {}),
    ...(trayIcon !== undefined ? { trayIcon } : {}),
    ...(onboardingCompleted !== undefined ? { onboardingCompleted } : {}),
    ...(agentMode !== undefined ? { agentMode } : {}),
    ...(webHost !== undefined ? { webHost } : {}),
    ...(dreams !== undefined ? { dreams } : {}),
    ...(agents !== undefined ? { agents } : {}),
  };
}
