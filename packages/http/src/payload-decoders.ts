import type {
  ApprovalLevel,
  AskQuestionsAnswer,
  AskQuestionsResult,
  DesktopAgentMode,
  DesktopApprovalDecision,
  DesktopAutomationSchedule,
  DesktopAutomationTrigger,
  DesktopClientHost,
  DesktopExtensionDesktopTabRuntimeIcon,
  DesktopExtensionSettingValue,
  DesktopExtensionTabChromePatch,
  DesktopHookEventName,
  DesktopHookScope,
  DesktopMcpCapabilityToggles,
  DesktopMcpScope,
  DesktopMcpTransportType,
  DesktopModelReasoningEffort,
  DesktopSkillRootKind,
  DesktopWebHostConfigUpdate,
  DesktopWorkspaceBinding,
  DesktopWorkspaceBuiltInToolTabKind,
  DesktopWorkspaceExtensionToolTabScope,
  DesktopWorkspaceToolTab,
  DesktopAgentsConfigUpdate,
  DesktopDreamConfigUpdate,
  GitChipAction,
  GitCommitRecord,
  ModelRef,
  ProviderConnectRequest,
  ProviderModelsUpdateRequest,
  UpdateConfigRequest,
  WorkLocationKind,
  WorkspaceCapabilityTrustDecision,
} from "@spiritagent/api/types";
import {
  parseChipNavigateMeta,
  type ComposerChipNavigateMeta,
} from "@spiritagent/api/lib/composer-chip-navigate-meta";

type ProviderJsonObject = NonNullable<ProviderConnectRequest["config"]>;
type ProviderCredentialChannel = NonNullable<ProviderConnectRequest["credentialChannels"]>[string];
type ProviderModelIntentEntry = NonNullable<ProviderConnectRequest["models"]>[number];
type ProviderModelIntentPatch = ProviderModelsUpdateRequest["patch"];
type ModelProfileOverride = NonNullable<ProviderModelIntentEntry["profile"]>;
type TranslucencyPreference = NonNullable<UpdateConfigRequest["translucency"]>;

export const APPROVAL_LEVELS = [
  "default",
  "bypass-approval",
] as const satisfies readonly ApprovalLevel[];
export const WORK_LOCATION_KINDS = [
  "local",
  "worktree",
] as const satisfies readonly WorkLocationKind[];
export const WORKSPACE_BINDINGS = [
  "project",
  "none",
] as const satisfies readonly DesktopWorkspaceBinding[];
export const DESKTOP_AGENT_MODES = [
  "agent",
  "plan",
  "ask",
  "debug",
] as const satisfies readonly DesktopAgentMode[];
export const TRANSLUCENCY_PREFERENCES = [
  "off",
  "sidebar",
  "all",
] as const satisfies readonly TranslucencyPreference[];
export const EFFORT_TOKENS = [
  "default",
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const satisfies readonly DesktopModelReasoningEffort[];
export const SKILL_ROOT_KINDS = [
  "user",
  "userAgents",
  "workspaceSpirit",
  "workspaceAgents",
] as const satisfies readonly DesktopSkillRootKind[];
export const MCP_SCOPES = ["user", "workspace"] as const satisfies readonly DesktopMcpScope[];
export const MCP_TRANSPORT_TYPES = [
  "stdio",
  "http",
] as const satisfies readonly DesktopMcpTransportType[];
export const HOOK_SCOPES = ["user", "workspace"] as const satisfies readonly DesktopHookScope[];
export const HOOK_EVENT_NAMES = [
  "sessionStart",
  "sessionEnd",
  "submitPrompt",
  "preToolUse",
  "postToolUse",
  "subagentStart",
  "subagentEnd",
] as const satisfies readonly DesktopHookEventName[];
export const GIT_CHIP_ACTIONS = [
  "commit",
  "push",
  "merge",
] as const satisfies readonly GitChipAction[];
export const WORKSPACE_CAPABILITY_TRUST_DECISIONS = [
  "allowOnce",
  "deny",
  "alwaysTrust",
] as const satisfies readonly WorkspaceCapabilityTrustDecision[];
export const BUILT_IN_TOOL_TAB_KINDS = [
  "files",
  "terminal",
  "git",
  "task",
] as const satisfies readonly DesktopWorkspaceBuiltInToolTabKind[];

export class BadRequestError extends Error {
  readonly statusCode = 400;

  constructor(message: string) {
    super(message);
    this.name = "BadRequestError";
  }
}

export function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function requireObject(value: unknown, fieldPath = "body"): Record<string, unknown> {
  if (!isJsonObject(value)) {
    throw new BadRequestError(`Expected ${fieldPath} to be a JSON object.`);
  }
  return value;
}

export function optionalObject(value: unknown, fieldPath = "body"): Record<string, unknown> {
  if (value === undefined) {
    return {};
  }
  return requireObject(value, fieldPath);
}

export function requireString(
  obj: Record<string, unknown>,
  key: string,
  options?: { nonEmpty?: boolean; trim?: boolean; fieldPath?: string },
): string {
  const fieldPath = options?.fieldPath ?? key;
  const raw = obj[key];
  if (typeof raw !== "string") {
    throw new BadRequestError(`Expected "${fieldPath}" to be a string.`);
  }
  const value = options?.trim ? raw.trim() : raw;
  if (options?.nonEmpty && value.trim().length === 0) {
    throw new BadRequestError(`Expected "${fieldPath}" to be a non-empty string.`);
  }
  return value;
}

export function optionalString(
  obj: Record<string, unknown>,
  key: string,
  options?: { nonEmpty?: boolean; trim?: boolean; fieldPath?: string },
): string | undefined {
  const raw = obj[key];
  if (raw === undefined) {
    return undefined;
  }
  return requireString(obj, key, options);
}

export function requireNullableString(
  obj: Record<string, unknown>,
  key: string,
  fieldPath = key,
): string | null {
  const raw = obj[key];
  if (raw === null) {
    return null;
  }
  if (typeof raw !== "string") {
    throw new BadRequestError(`Expected "${fieldPath}" to be a string or null.`);
  }
  return raw;
}

export function optionalNullableString(
  obj: Record<string, unknown>,
  key: string,
  fieldPath = key,
): string | null | undefined {
  const raw = obj[key];
  if (raw === undefined) {
    return undefined;
  }
  return requireNullableString(obj, key, fieldPath);
}

export function requireBoolean(
  obj: Record<string, unknown>,
  key: string,
  fieldPath = key,
): boolean {
  const raw = obj[key];
  if (typeof raw !== "boolean") {
    throw new BadRequestError(`Expected "${fieldPath}" to be a boolean.`);
  }
  return raw;
}

export function optionalBoolean(
  obj: Record<string, unknown>,
  key: string,
  fieldPath = key,
): boolean | undefined {
  const raw = obj[key];
  if (raw === undefined) {
    return undefined;
  }
  return requireBoolean(obj, key, fieldPath);
}

export function requireFiniteNumber(
  obj: Record<string, unknown>,
  key: string,
  fieldPath = key,
): number {
  const raw = obj[key];
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    throw new BadRequestError(`Expected "${fieldPath}" to be a finite number.`);
  }
  return raw;
}

export function optionalFiniteNumber(
  obj: Record<string, unknown>,
  key: string,
  fieldPath = key,
): number | undefined {
  const raw = obj[key];
  if (raw === undefined) {
    return undefined;
  }
  return requireFiniteNumber(obj, key, fieldPath);
}

export function requireEnum<T extends string>(
  obj: Record<string, unknown>,
  key: string,
  allowed: readonly T[],
  fieldPath = key,
): T {
  const raw = obj[key];
  if (typeof raw !== "string" || !(allowed as readonly string[]).includes(raw)) {
    throw new BadRequestError(`Expected "${fieldPath}" to be one of: ${allowed.join(", ")}.`);
  }
  return raw as T;
}

export function optionalEnum<T extends string>(
  obj: Record<string, unknown>,
  key: string,
  allowed: readonly T[],
  fieldPath = key,
): T | undefined {
  const raw = obj[key];
  if (raw === undefined) {
    return undefined;
  }
  return requireEnum(obj, key, allowed, fieldPath);
}

export function requireStringArray(
  obj: Record<string, unknown>,
  key: string,
  fieldPath = key,
): string[] {
  const raw = obj[key];
  if (!Array.isArray(raw)) {
    throw new BadRequestError(`Expected "${fieldPath}" to be an array of strings.`);
  }
  for (let i = 0; i < raw.length; i += 1) {
    if (typeof raw[i] !== "string") {
      throw new BadRequestError(`Expected "${fieldPath}[${i}]" to be a string.`);
    }
  }
  return raw as string[];
}

export function optionalStringArray(
  obj: Record<string, unknown>,
  key: string,
  fieldPath = key,
): string[] | undefined {
  const raw = obj[key];
  if (raw === undefined) {
    return undefined;
  }
  return requireStringArray(obj, key, fieldPath);
}

export function requireRecordOfStrings(
  obj: Record<string, unknown>,
  key: string,
  fieldPath = key,
): Record<string, string> {
  const raw = requireObject(obj[key], fieldPath);
  const out: Record<string, string> = {};
  for (const [entryKey, entryVal] of Object.entries(raw)) {
    if (typeof entryVal !== "string") {
      throw new BadRequestError(`Expected "${fieldPath}.${entryKey}" to be a string.`);
    }
    out[entryKey] = entryVal;
  }
  return out;
}

export function optionalRecordOfStrings(
  obj: Record<string, unknown>,
  key: string,
  fieldPath = key,
): Record<string, string> | undefined {
  if (obj[key] === undefined) {
    return undefined;
  }
  return requireRecordOfStrings(obj, key, fieldPath);
}

function assertJsonValue(value: unknown, fieldPath: string): void {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  ) {
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertJsonValue(value[i], `${fieldPath}[${i}]`);
    }
    return;
  }
  if (isJsonObject(value)) {
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) {
        assertJsonValue(v, `${fieldPath}.${k}`);
      }
    }
    return;
  }
  throw new BadRequestError(`Expected "${fieldPath}" to be a valid JSON value.`);
}

export function decodeJsonObject(value: unknown, fieldPath: string): ProviderJsonObject {
  const obj = requireObject(value, fieldPath);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined) {
      continue;
    }
    assertJsonValue(v, `${fieldPath}.${k}`);
    out[k] = v;
  }
  return out as ProviderJsonObject;
}

export function optionalJsonObjectField(
  obj: Record<string, unknown>,
  key: string,
  fieldPath = key,
): ProviderJsonObject | undefined {
  if (obj[key] === undefined) {
    return undefined;
  }
  return decodeJsonObject(obj[key], fieldPath);
}

export function decodeWebWindowId(value: unknown, fieldPath = "windowId"): string {
  if (value === undefined || value === null) {
    return "web";
  }
  if (typeof value !== "string") {
    throw new BadRequestError(`Expected "${fieldPath}" to be a string.`);
  }
  return value.trim() || "web";
}

export function decodeModelRef(
  value: unknown,
  fieldPath = "modelRef",
  options?: { allowEmpty?: boolean },
): ModelRef {
  const obj = requireObject(value, fieldPath);
  const nonEmpty = options?.allowEmpty !== true;
  const providerId = requireString(obj, "providerId", {
    nonEmpty,
    fieldPath: `${fieldPath}.providerId`,
  });
  const name = requireString(obj, "name", {
    nonEmpty,
    fieldPath: `${fieldPath}.name`,
  });
  return { providerId, name };
}

export function decodeOptionalModelRef(
  obj: Record<string, unknown>,
  key: string,
  options?: { allowEmpty?: boolean; fieldPath?: string },
): ModelRef | undefined {
  if (obj[key] === undefined) {
    return undefined;
  }
  return decodeModelRef(obj[key], options?.fieldPath ?? key, options);
}

export function decodeClientHost(value: unknown, fieldPath = "clientHost"): DesktopClientHost {
  const obj = requireObject(value, fieldPath);
  const kind = requireEnum(obj, "kind", ["web"] as const, `${fieldPath}.kind`);
  const pageUrl = requireString(obj, "pageUrl", {
    nonEmpty: true,
    fieldPath: `${fieldPath}.pageUrl`,
  });
  return { kind, pageUrl };
}

export function decodeOptionalClientHost(
  obj: Record<string, unknown>,
  key = "clientHost",
): DesktopClientHost | undefined {
  if (obj[key] === undefined) {
    return undefined;
  }
  return decodeClientHost(obj[key], key);
}

export function decodeApprovalLevel(value: unknown, fieldPath = "approvalLevel"): ApprovalLevel {
  if (typeof value !== "string" || !(APPROVAL_LEVELS as readonly string[]).includes(value)) {
    throw new BadRequestError(
      `Expected "${fieldPath}" to be one of: ${APPROVAL_LEVELS.join(", ")}.`,
    );
  }
  return value as ApprovalLevel;
}

export function decodeWorkLocationKind(
  value: unknown,
  fieldPath = "workLocation",
): WorkLocationKind {
  if (typeof value !== "string" || !(WORK_LOCATION_KINDS as readonly string[]).includes(value)) {
    throw new BadRequestError(
      `Expected "${fieldPath}" to be one of: ${WORK_LOCATION_KINDS.join(", ")}.`,
    );
  }
  return value as WorkLocationKind;
}

export function decodeWorkspaceBinding(
  value: unknown,
  fieldPath = "workspaceBinding",
): DesktopWorkspaceBinding {
  if (typeof value !== "string" || !(WORKSPACE_BINDINGS as readonly string[]).includes(value)) {
    throw new BadRequestError(
      `Expected "${fieldPath}" to be one of: ${WORKSPACE_BINDINGS.join(", ")}.`,
    );
  }
  return value as DesktopWorkspaceBinding;
}

export function decodeApprovalDecision(
  value: unknown,
  fieldPath = "decision",
): DesktopApprovalDecision {
  const obj = requireObject(value, fieldPath);
  const kind = requireEnum(
    obj,
    "kind",
    ["allow", "deny", "guidance"] as const,
    `${fieldPath}.kind`,
  );
  if (kind === "allow") {
    const remember = optionalEnum(
      obj,
      "remember",
      ["session", "config"] as const,
      `${fieldPath}.remember`,
    );
    return {
      kind: "allow",
      ...(remember !== undefined ? { remember } : {}),
    };
  }
  if (kind === "deny") {
    const resultText = optionalString(obj, "resultText", {
      fieldPath: `${fieldPath}.resultText`,
    });
    return {
      kind: "deny",
      ...(resultText !== undefined ? { resultText } : {}),
    };
  }
  const userMessage = requireString(obj, "userMessage", {
    fieldPath: `${fieldPath}.userMessage`,
  });
  const resultText = optionalString(obj, "resultText", {
    fieldPath: `${fieldPath}.resultText`,
  });
  return {
    kind: "guidance",
    userMessage,
    ...(resultText !== undefined ? { resultText } : {}),
  };
}

export function decodeAskQuestionsResult(value: unknown, fieldPath = "result"): AskQuestionsResult {
  const obj = requireObject(value, fieldPath);
  const status = requireEnum(
    obj,
    "status",
    ["answered", "skipped"] as const,
    `${fieldPath}.status`,
  );
  if (obj.answers === undefined) {
    return { status };
  }
  if (!Array.isArray(obj.answers)) {
    throw new BadRequestError(`Expected "${fieldPath}.answers" to be an array.`);
  }
  const answers: AskQuestionsAnswer[] = obj.answers.map((entry, idx) => {
    const itemPath = `${fieldPath}.answers[${idx}]`;
    const item = requireObject(entry, itemPath);
    const questionId = requireString(item, "questionId", {
      nonEmpty: true,
      fieldPath: `${itemPath}.questionId`,
    });
    const selectedOptionIds = requireStringArray(
      item,
      "selectedOptionIds",
      `${itemPath}.selectedOptionIds`,
    );
    const customText = optionalString(item, "customText", {
      fieldPath: `${itemPath}.customText`,
    });
    return {
      questionId,
      selectedOptionIds,
      ...(customText !== undefined ? { customText } : {}),
    };
  });
  return { status, answers };
}

export function decodeOptionalChipNavigateMeta(
  obj: Record<string, unknown>,
  key = "chipNavigateMeta",
): { chipNavigateMeta: ComposerChipNavigateMeta[] } | Record<string, never> {
  const raw = obj[key];
  if (raw === undefined) {
    return {};
  }
  if (!Array.isArray(raw)) {
    throw new BadRequestError(`Expected "${key}" to be an array.`);
  }
  if (raw.length === 0) {
    return {};
  }
  const parsed = parseChipNavigateMeta(raw);
  if (!parsed) {
    throw new BadRequestError(`Invalid "${key}" payload.`);
  }
  return { chipNavigateMeta: parsed };
}

export function decodeExtensionSettingValues(
  value: unknown,
  fieldPath = "values",
): Record<string, DesktopExtensionSettingValue> {
  const obj = requireObject(value, fieldPath);
  const out: Record<string, DesktopExtensionSettingValue> = {};
  for (const [entryKey, entryVal] of Object.entries(obj)) {
    if (
      entryVal === null ||
      typeof entryVal === "string" ||
      typeof entryVal === "boolean" ||
      (typeof entryVal === "number" && Number.isFinite(entryVal))
    ) {
      out[entryKey] = entryVal;
    } else {
      throw new BadRequestError(
        `Expected "${fieldPath}.${entryKey}" to be a string, boolean, finite number, or null.`,
      );
    }
  }
  return out;
}

export function decodeExtensionTabIcon(
  value: unknown,
  fieldPath = "icon",
): DesktopExtensionDesktopTabRuntimeIcon {
  const obj = requireObject(value, fieldPath);
  const type = requireEnum(obj, "type", ["spirit", "file", "image"] as const, `${fieldPath}.type`);
  if (type === "spirit") {
    return {
      type: "spirit",
      name: requireString(obj, "name", { nonEmpty: true, fieldPath: `${fieldPath}.name` }),
    };
  }
  if (type === "file") {
    const monochrome = optionalBoolean(obj, "monochrome", `${fieldPath}.monochrome`);
    return {
      type: "file",
      path: requireString(obj, "path", { nonEmpty: true, fieldPath: `${fieldPath}.path` }),
      ...(monochrome !== undefined ? { monochrome } : {}),
    };
  }
  const monochrome = optionalBoolean(obj, "monochrome", `${fieldPath}.monochrome`);
  return {
    type: "image",
    dataUrl: requireString(obj, "dataUrl", { nonEmpty: true, fieldPath: `${fieldPath}.dataUrl` }),
    ...(monochrome !== undefined ? { monochrome } : {}),
  };
}

export function decodeExtensionTabChromePatch(
  value: unknown,
  fieldPath = "patch",
): DesktopExtensionTabChromePatch {
  const obj = requireObject(value, fieldPath);
  const title = optionalString(obj, "title", { fieldPath: `${fieldPath}.title` });
  const dirty = optionalBoolean(obj, "dirty", `${fieldPath}.dirty`);
  const icon =
    obj.icon !== undefined ? decodeExtensionTabIcon(obj.icon, `${fieldPath}.icon`) : undefined;
  return {
    ...(title !== undefined ? { title } : {}),
    ...(icon !== undefined ? { icon } : {}),
    ...(dirty !== undefined ? { dirty } : {}),
    ...(obj.params !== undefined ? { params: obj.params } : {}),
  };
}

function decodeWorkspaceExtensionTabScope(
  value: unknown,
  fieldPath: string,
): DesktopWorkspaceExtensionToolTabScope {
  const obj = requireObject(value, fieldPath);
  const kind = requireEnum(
    obj,
    "kind",
    ["window-shared", "workspace", "session"] as const,
    `${fieldPath}.kind`,
  );
  if (kind === "window-shared") {
    return { kind: "window-shared" };
  }
  if (kind === "workspace") {
    return {
      kind: "workspace",
      workspaceRoot: requireString(obj, "workspaceRoot", {
        nonEmpty: true,
        fieldPath: `${fieldPath}.workspaceRoot`,
      }),
    };
  }
  return {
    kind: "session",
    sessionKey: requireString(obj, "sessionKey", {
      nonEmpty: true,
      fieldPath: `${fieldPath}.sessionKey`,
    }),
  };
}

export function decodeWorkspaceToolTabs(
  value: unknown,
  fieldPath = "tabs",
): DesktopWorkspaceToolTab[] {
  if (!Array.isArray(value)) {
    throw new BadRequestError(`Expected "${fieldPath}" to be an array.`);
  }
  return value.map((entry, idx) => {
    const itemPath = `${fieldPath}[${idx}]`;
    const obj = requireObject(entry, itemPath);
    const id = requireString(obj, "id", { nonEmpty: true, fieldPath: `${itemPath}.id` });
    const tabTitle = optionalString(obj, "tabTitle", { fieldPath: `${itemPath}.tabTitle` });
    const tabDirty = optionalBoolean(obj, "tabDirty", `${itemPath}.tabDirty`);
    const kind = requireEnum(obj, "kind", ["built-in", "extension"] as const, `${itemPath}.kind`);
    if (kind === "built-in") {
      const builtInKind = requireEnum(
        obj,
        "builtInKind",
        BUILT_IN_TOOL_TAB_KINDS,
        `${itemPath}.builtInKind`,
      );
      const filesWorkspacePath = optionalString(obj, "filesWorkspacePath", {
        fieldPath: `${itemPath}.filesWorkspacePath`,
      });
      const filesViewMode = optionalEnum(
        obj,
        "filesViewMode",
        ["edit", "preview"] as const,
        `${itemPath}.filesViewMode`,
      );
      const taskKey = optionalString(obj, "taskKey", { fieldPath: `${itemPath}.taskKey` });
      const pinnedTitle = optionalBoolean(obj, "pinnedTitle", `${itemPath}.pinnedTitle`);
      return {
        id,
        kind: "built-in",
        builtInKind,
        ...(tabTitle !== undefined ? { tabTitle } : {}),
        ...(tabDirty !== undefined ? { tabDirty } : {}),
        ...(filesWorkspacePath !== undefined ? { filesWorkspacePath } : {}),
        ...(filesViewMode !== undefined ? { filesViewMode } : {}),
        ...(taskKey !== undefined ? { taskKey } : {}),
        ...(pinnedTitle !== undefined ? { pinnedTitle } : {}),
      };
    }

    const extensionId = requireString(obj, "extensionId", {
      nonEmpty: true,
      fieldPath: `${itemPath}.extensionId`,
    });
    const contributionId = requireString(obj, "contributionId", {
      nonEmpty: true,
      fieldPath: `${itemPath}.contributionId`,
    });
    const instanceId = requireString(obj, "instanceId", {
      nonEmpty: true,
      fieldPath: `${itemPath}.instanceId`,
    });
    const channelId = requireString(obj, "channelId", {
      nonEmpty: true,
      fieldPath: `${itemPath}.channelId`,
    });
    const scope = decodeWorkspaceExtensionTabScope(obj.scope, `${itemPath}.scope`);
    const navigationRevision = optionalFiniteNumber(
      obj,
      "navigationRevision",
      `${itemPath}.navigationRevision`,
    );
    const icon =
      obj.icon !== undefined ? decodeExtensionTabIcon(obj.icon, `${itemPath}.icon`) : undefined;
    return {
      id,
      kind: "extension",
      extensionId,
      contributionId,
      instanceId,
      channelId,
      scope,
      ...(tabTitle !== undefined ? { tabTitle } : {}),
      ...(tabDirty !== undefined ? { tabDirty } : {}),
      ...(obj.initialParams !== undefined ? { initialParams: obj.initialParams } : {}),
      ...(navigationRevision !== undefined ? { navigationRevision } : {}),
      ...(icon !== undefined ? { icon } : {}),
    };
  });
}

export function decodeMcpCapabilities(
  value: unknown,
  fieldPath = "capabilities",
): Partial<DesktopMcpCapabilityToggles> {
  const obj = requireObject(value, fieldPath);
  const tools = optionalBoolean(obj, "tools", `${fieldPath}.tools`);
  const resources = optionalBoolean(obj, "resources", `${fieldPath}.resources`);
  const prompts = optionalBoolean(obj, "prompts", `${fieldPath}.prompts`);
  return {
    ...(tools !== undefined ? { tools } : {}),
    ...(resources !== undefined ? { resources } : {}),
    ...(prompts !== undefined ? { prompts } : {}),
  };
}

export function decodeProviderCredentialChannels(
  value: unknown,
  fieldPath = "credentialChannels",
): Record<string, ProviderCredentialChannel> {
  const obj = requireObject(value, fieldPath);
  const out: Record<string, ProviderCredentialChannel> = {};
  for (const [slot, entry] of Object.entries(obj)) {
    const slotPath = `${fieldPath}.${slot}`;
    const channelObj = requireObject(entry, slotPath);
    const val = optionalString(channelObj, "value", { fieldPath: `${slotPath}.value` });
    const env = optionalString(channelObj, "env", { fieldPath: `${slotPath}.env` });
    let keyring: { service: string; account: string } | undefined;
    if (channelObj.keyring !== undefined) {
      const keyringObj = requireObject(channelObj.keyring, `${slotPath}.keyring`);
      keyring = {
        service: requireString(keyringObj, "service", {
          nonEmpty: true,
          fieldPath: `${slotPath}.keyring.service`,
        }),
        account: requireString(keyringObj, "account", {
          nonEmpty: true,
          fieldPath: `${slotPath}.keyring.account`,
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

const MODEL_CAPABILITIES = [
  "languageModel",
  "image",
  "audio",
  "video",
  "imageGeneration",
  "videoGeneration",
] as const satisfies readonly NonNullable<ModelProfileOverride["capabilities"]>[number][];

const MODEL_PROFILE_OVERRIDE_ALLOWED_KEYS: ReadonlySet<string> = new Set([
  "displayName",
  "description",
  "capabilities",
  "contextLength",
  "outputLimit",
  "effort",
  "thinking",
  "serviceTiers",
  "modes",
  "applyPatch",
  "dataPolicy",
  "audioInputSupport",
  "pricing",
]);

const MODEL_PRICING_ALLOWED_KEYS: ReadonlySet<string> = new Set([
  "inputPerTokenUsd",
  "outputPerTokenUsd",
  "cachedInputPerTokenUsd",
  "imagePerUnitUsd",
  "requestPerCallUsd",
  "additionalPricing",
  "imagePerMegapixelUsd",
  "imageExamplePricing",
  "videoExamplePricing",
  "videoDurationPricing",
]);

const MODEL_PRICING_STRING_KEYS = [
  "inputPerTokenUsd",
  "outputPerTokenUsd",
  "cachedInputPerTokenUsd",
  "imagePerUnitUsd",
  "requestPerCallUsd",
  "imagePerMegapixelUsd",
] as const;

function assertAllowedProfileKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  fieldPath: string,
): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw new BadRequestError(`Unknown key "${key}" in "${fieldPath}".`);
    }
  }
}

function decodeModelPricingProfile(
  value: unknown,
  fieldPath: string,
): NonNullable<ModelProfileOverride["pricing"]> {
  const obj = requireObject(value, fieldPath);
  assertAllowedProfileKeys(obj, MODEL_PRICING_ALLOWED_KEYS, fieldPath);
  const pricing: NonNullable<ModelProfileOverride["pricing"]> = {};
  for (const key of MODEL_PRICING_STRING_KEYS) {
    const val = optionalString(obj, key, { fieldPath: `${fieldPath}.${key}` });
    if (val !== undefined) {
      pricing[key] = val;
    }
  }
  if (obj.additionalPricing !== undefined) {
    const additionalObj = requireObject(obj.additionalPricing, `${fieldPath}.additionalPricing`);
    const additional: Record<string, string> = {};
    for (const [k, v] of Object.entries(additionalObj)) {
      if (k === "__proto__" || k === "constructor" || k === "prototype") {
        throw new BadRequestError(`Forbidden key "${k}" in "${fieldPath}.additionalPricing".`);
      }
      if (v === undefined) continue;
      if (typeof v !== "string") {
        throw new BadRequestError(`Expected "${fieldPath}.additionalPricing.${k}" to be a string.`);
      }
      additional[k] = v;
    }
    pricing.additionalPricing = additional;
  }
  for (const exampleKey of ["imageExamplePricing", "videoExamplePricing"] as const) {
    if (obj[exampleKey] !== undefined) {
      const exPath = `${fieldPath}.${exampleKey}`;
      const exObj = requireObject(obj[exampleKey], exPath);
      assertAllowedProfileKeys(exObj, new Set(["priceUsd", "description"]), exPath);
      const priceUsd = optionalString(exObj, "priceUsd", { fieldPath: `${exPath}.priceUsd` });
      const description = optionalString(exObj, "description", {
        fieldPath: `${exPath}.description`,
      });
      pricing[exampleKey] = {
        ...(priceUsd !== undefined ? { priceUsd } : {}),
        ...(description !== undefined ? { description } : {}),
      };
    }
  }
  if (obj.videoDurationPricing !== undefined) {
    if (!Array.isArray(obj.videoDurationPricing)) {
      throw new BadRequestError(`Expected "${fieldPath}.videoDurationPricing" to be an array.`);
    }
    pricing.videoDurationPricing = obj.videoDurationPricing.map((entry, index) => {
      const entryPath = `${fieldPath}.videoDurationPricing[${index}]`;
      const entryObj = requireObject(entry, entryPath);
      assertAllowedProfileKeys(
        entryObj,
        new Set(["resolution", "audio", "costPerSecondUsd"]),
        entryPath,
      );
      const resolution = requireString(entryObj, "resolution", {
        nonEmpty: true,
        fieldPath: `${entryPath}.resolution`,
      });
      const audio = optionalBoolean(entryObj, "audio", `${entryPath}.audio`);
      const costPerSecondUsd = optionalString(entryObj, "costPerSecondUsd", {
        fieldPath: `${entryPath}.costPerSecondUsd`,
      });
      return {
        resolution,
        ...(audio !== undefined ? { audio } : {}),
        ...(costPerSecondUsd !== undefined ? { costPerSecondUsd } : {}),
      };
    });
  }
  return pricing;
}

function decodeModelProfileOverride(value: unknown, fieldPath: string): ModelProfileOverride {
  const obj = requireObject(value, fieldPath);
  assertAllowedProfileKeys(obj, MODEL_PROFILE_OVERRIDE_ALLOWED_KEYS, fieldPath);
  const displayName = optionalString(obj, "displayName", { fieldPath: `${fieldPath}.displayName` });
  const description = optionalString(obj, "description", { fieldPath: `${fieldPath}.description` });
  const dataPolicy = optionalEnum(
    obj,
    "dataPolicy",
    ["standard", "contributor"] as const,
    `${fieldPath}.dataPolicy`,
  );
  const audioInputSupport = optionalEnum(
    obj,
    "audioInputSupport",
    ["partial"] as const,
    `${fieldPath}.audioInputSupport`,
  );
  let capabilities: ModelProfileOverride["capabilities"];
  if (obj.capabilities !== undefined) {
    if (!Array.isArray(obj.capabilities)) {
      throw new BadRequestError(`Expected "${fieldPath}.capabilities" to be an array.`);
    }
    capabilities = obj.capabilities.map((cap, index) => {
      if (typeof cap !== "string" || !(MODEL_CAPABILITIES as readonly string[]).includes(cap)) {
        throw new BadRequestError(
          `Expected "${fieldPath}.capabilities[${index}]" to be one of ${MODEL_CAPABILITIES.join(", ")}.`,
        );
      }
      return cap as (typeof MODEL_CAPABILITIES)[number];
    });
  }
  const contextLength = optionalFiniteNumber(obj, "contextLength", `${fieldPath}.contextLength`);
  if (contextLength !== undefined && contextLength <= 0) {
    throw new BadRequestError(`Expected "${fieldPath}.contextLength" to be a positive number.`);
  }
  const outputLimit = optionalFiniteNumber(obj, "outputLimit", `${fieldPath}.outputLimit`);
  if (outputLimit !== undefined && outputLimit <= 0) {
    throw new BadRequestError(`Expected "${fieldPath}.outputLimit" to be a positive number.`);
  }
  let effort: ModelProfileOverride["effort"];
  if (obj.effort !== undefined) {
    const effortPath = `${fieldPath}.effort`;
    const effortObj = requireObject(obj.effort, effortPath);
    assertAllowedProfileKeys(effortObj, new Set(["values", "default"]), effortPath);
    if (!Array.isArray(effortObj.values)) {
      throw new BadRequestError(`Expected "${effortPath}.values" to be an array.`);
    }
    const values = effortObj.values.map((token, index) => {
      if (typeof token !== "string" || !(EFFORT_TOKENS as readonly string[]).includes(token)) {
        throw new BadRequestError(`Invalid effort token at "${effortPath}.values[${index}]".`);
      }
      return token as DesktopModelReasoningEffort;
    });
    const defaultEffort = optionalEnum(
      effortObj,
      "default",
      EFFORT_TOKENS,
      `${effortPath}.default`,
    );
    effort = {
      values,
      ...(defaultEffort !== undefined ? { default: defaultEffort } : {}),
    };
  }
  let thinking: ModelProfileOverride["thinking"];
  if (obj.thinking !== undefined) {
    const thinkingPath = `${fieldPath}.thinking`;
    const thinkingObj = requireObject(obj.thinking, thinkingPath);
    if (thinkingObj.always === true) {
      assertAllowedProfileKeys(thinkingObj, new Set(["always"]), thinkingPath);
      thinking = { always: true };
    } else if (thinkingObj.switchable === true) {
      assertAllowedProfileKeys(
        thinkingObj,
        new Set(["switchable", "defaultState", "blockedEfforts"]),
        thinkingPath,
      );
      const defaultState = optionalEnum(
        thinkingObj,
        "defaultState",
        ["on", "off"] as const,
        `${thinkingPath}.defaultState`,
      );
      let blockedEfforts: DesktopModelReasoningEffort[] | undefined;
      if (thinkingObj.blockedEfforts !== undefined) {
        if (!Array.isArray(thinkingObj.blockedEfforts)) {
          throw new BadRequestError(`Expected "${thinkingPath}.blockedEfforts" to be an array.`);
        }
        blockedEfforts = thinkingObj.blockedEfforts.map((token, index) => {
          if (typeof token !== "string" || !(EFFORT_TOKENS as readonly string[]).includes(token)) {
            throw new BadRequestError(
              `Invalid blocked effort at "${thinkingPath}.blockedEfforts[${index}]".`,
            );
          }
          return token as DesktopModelReasoningEffort;
        });
      }
      thinking = {
        switchable: true,
        ...(defaultState !== undefined ? { defaultState } : {}),
        ...(blockedEfforts !== undefined ? { blockedEfforts } : {}),
      };
    } else {
      throw new BadRequestError(
        `Expected "${thinkingPath}" to declare either { always: true } or { switchable: true }.`,
      );
    }
  }
  let serviceTiers: ModelProfileOverride["serviceTiers"];
  if (obj.serviceTiers !== undefined) {
    if (!Array.isArray(obj.serviceTiers)) {
      throw new BadRequestError(`Expected "${fieldPath}.serviceTiers" to be an array.`);
    }
    serviceTiers = obj.serviceTiers.map((tier, index) => {
      const tierPath = `${fieldPath}.serviceTiers[${index}]`;
      const tierObj = requireObject(tier, tierPath);
      assertAllowedProfileKeys(
        tierObj,
        new Set(["id", "displayName", "description", "maxInputTokens"]),
        tierPath,
      );
      const id = requireString(tierObj, "id", { nonEmpty: true, fieldPath: `${tierPath}.id` });
      const tierDisplayName = optionalString(tierObj, "displayName", {
        fieldPath: `${tierPath}.displayName`,
      });
      const tierDescription = optionalString(tierObj, "description", {
        fieldPath: `${tierPath}.description`,
      });
      const maxInputTokens = optionalFiniteNumber(
        tierObj,
        "maxInputTokens",
        `${tierPath}.maxInputTokens`,
      );
      if (
        maxInputTokens !== undefined &&
        (!Number.isInteger(maxInputTokens) || maxInputTokens <= 0)
      ) {
        throw new BadRequestError(
          `Expected "${tierPath}.maxInputTokens" to be a positive integer.`,
        );
      }
      return {
        id,
        ...(tierDisplayName !== undefined ? { displayName: tierDisplayName } : {}),
        ...(tierDescription !== undefined ? { description: tierDescription } : {}),
        ...(maxInputTokens !== undefined ? { maxInputTokens } : {}),
      };
    });
  }
  let modes: string[] | undefined;
  if (obj.modes !== undefined) {
    if (!Array.isArray(obj.modes)) {
      throw new BadRequestError(`Expected "${fieldPath}.modes" to be an array.`);
    }
    modes = obj.modes.map((mode, index) => {
      if (typeof mode !== "string" || mode.trim().length === 0) {
        throw new BadRequestError(
          `Expected "${fieldPath}.modes[${index}]" to be a non-empty string.`,
        );
      }
      return mode;
    });
  }
  const applyPatch = optionalBoolean(obj, "applyPatch", `${fieldPath}.applyPatch`);
  const pricing =
    obj.pricing !== undefined
      ? decodeModelPricingProfile(obj.pricing, `${fieldPath}.pricing`)
      : undefined;

  return {
    ...(displayName !== undefined ? { displayName } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(capabilities !== undefined ? { capabilities } : {}),
    ...(contextLength !== undefined ? { contextLength } : {}),
    ...(outputLimit !== undefined ? { outputLimit } : {}),
    ...(effort !== undefined ? { effort } : {}),
    ...(thinking !== undefined ? { thinking } : {}),
    ...(serviceTiers !== undefined ? { serviceTiers } : {}),
    ...(modes !== undefined ? { modes } : {}),
    ...(applyPatch !== undefined ? { applyPatch } : {}),
    ...(dataPolicy !== undefined ? { dataPolicy } : {}),
    ...(audioInputSupport !== undefined ? { audioInputSupport } : {}),
    ...(pricing !== undefined ? { pricing } : {}),
  };
}

export function decodeProviderModelIntentEntry(
  value: unknown,
  fieldPath = "model",
): ProviderModelIntentEntry {
  const obj = requireObject(value, fieldPath);
  const name = requireString(obj, "name", { nonEmpty: true, fieldPath: `${fieldPath}.name` });
  const effort = optionalEnum(obj, "effort", EFFORT_TOKENS, `${fieldPath}.effort`);
  const thinkingEnabled = optionalBoolean(obj, "thinkingEnabled", `${fieldPath}.thinkingEnabled`);
  const serviceTier = optionalString(obj, "serviceTier", {
    fieldPath: `${fieldPath}.serviceTier`,
  });
  const mode = optionalString(obj, "mode", { fieldPath: `${fieldPath}.mode` });
  const profile =
    obj.profile !== undefined
      ? decodeModelProfileOverride(obj.profile, `${fieldPath}.profile`)
      : undefined;
  return {
    name,
    ...(effort !== undefined ? { effort } : {}),
    ...(thinkingEnabled !== undefined ? { thinkingEnabled } : {}),
    ...(serviceTier !== undefined ? { serviceTier } : {}),
    ...(mode !== undefined ? { mode } : {}),
    ...(profile !== undefined ? { profile } : {}),
  };
}

const PROVIDER_MODEL_INTENT_PATCH_KEYS: ReadonlySet<string> = new Set([
  "effort",
  "thinkingEnabled",
  "serviceTier",
  "mode",
  "profile",
]);

export function decodeProviderModelIntentPatch(
  value: unknown,
  fieldPath = "patch",
): ProviderModelIntentPatch {
  const obj = requireObject(value, fieldPath);
  for (const key of Object.keys(obj)) {
    if (!PROVIDER_MODEL_INTENT_PATCH_KEYS.has(key)) {
      throw new BadRequestError(`Unexpected field "${fieldPath}.${key}".`);
    }
  }
  const patch: ProviderModelIntentPatch = {};
  if (obj.effort !== undefined) {
    patch.effort =
      obj.effort === null ? null : requireEnum(obj, "effort", EFFORT_TOKENS, `${fieldPath}.effort`);
  }
  if (obj.thinkingEnabled !== undefined) {
    patch.thinkingEnabled =
      obj.thinkingEnabled === null
        ? null
        : requireBoolean(obj, "thinkingEnabled", `${fieldPath}.thinkingEnabled`);
  }
  if (obj.serviceTier !== undefined) {
    patch.serviceTier =
      obj.serviceTier === null
        ? null
        : requireString(obj, "serviceTier", {
            nonEmpty: true,
            fieldPath: `${fieldPath}.serviceTier`,
          });
  }
  if (obj.mode !== undefined) {
    patch.mode =
      obj.mode === null
        ? null
        : requireString(obj, "mode", {
            nonEmpty: true,
            fieldPath: `${fieldPath}.mode`,
          });
  }
  if (obj.profile !== undefined) {
    patch.profile =
      obj.profile === null ? null : decodeModelProfileOverride(obj.profile, `${fieldPath}.profile`);
  }
  return patch;
}

export function decodeOptionalSetActiveModel(
  obj: Record<string, unknown>,
  key = "setActiveModel",
): ModelRef | boolean | undefined {
  const raw = obj[key];
  if (raw === undefined) {
    return undefined;
  }
  if (typeof raw === "boolean") {
    return raw;
  }
  return decodeModelRef(raw, key);
}

function decodeAutomationSchedule(value: unknown, fieldPath: string): DesktopAutomationSchedule {
  const obj = requireObject(value, fieldPath);
  const kind = requireEnum(
    obj,
    "kind",
    ["hourly", "daily", "weekly"] as const,
    `${fieldPath}.kind`,
  );
  if (kind === "hourly") {
    return { kind: "hourly" };
  }
  const hour = requireFiniteNumber(obj, "hour", `${fieldPath}.hour`);
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) {
    throw new BadRequestError(`Expected "${fieldPath}.hour" to be an integer between 0 and 23.`);
  }
  const minute = requireFiniteNumber(obj, "minute", `${fieldPath}.minute`);
  if (!Number.isInteger(minute) || minute < 0 || minute > 59) {
    throw new BadRequestError(`Expected "${fieldPath}.minute" to be an integer between 0 and 59.`);
  }
  if (kind === "daily") {
    return { kind: "daily", hour, minute };
  }
  const weekday = requireFiniteNumber(obj, "weekday", `${fieldPath}.weekday`);
  if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) {
    throw new BadRequestError(`Expected "${fieldPath}.weekday" to be an integer between 0 and 6.`);
  }
  return {
    kind: "weekly",
    weekday: weekday as 0 | 1 | 2 | 3 | 4 | 5 | 6,
    hour,
    minute,
  };
}

export function decodeAutomationTrigger(
  value: unknown,
  fieldPath = "trigger",
): DesktopAutomationTrigger {
  const obj = requireObject(value, fieldPath);
  const kind = requireString(obj, "kind", { nonEmpty: true, fieldPath: `${fieldPath}.kind` });
  if (kind === "time") {
    return {
      kind: "time",
      schedule: decodeAutomationSchedule(obj.schedule, `${fieldPath}.schedule`),
    };
  }
  if (kind.startsWith("extension:") && kind.length > "extension:".length) {
    const config = decodeJsonObject(obj.config, `${fieldPath}.config`);
    const label = requireString(obj, "label", { fieldPath: `${fieldPath}.label` });
    const state = optionalJsonObjectField(obj, "state", `${fieldPath}.state`);
    return {
      kind: kind as `extension:${string}`,
      config,
      label,
      ...(state !== undefined ? { state } : {}),
    };
  }
  throw new BadRequestError(
    `Expected "${fieldPath}.kind" to be "time" or start with "extension:".`,
  );
}

export function decodeGitCommitRecords(
  value: unknown,
  fieldPath = "existingLogCommits",
): GitCommitRecord[] {
  if (!Array.isArray(value)) {
    throw new BadRequestError(`Expected "${fieldPath}" to be an array.`);
  }
  return value.map((entry, idx) => {
    const itemPath = `${fieldPath}[${idx}]`;
    const obj = requireObject(entry, itemPath);
    return {
      oid: requireString(obj, "oid", { nonEmpty: true, fieldPath: `${itemPath}.oid` }),
      parents: requireStringArray(obj, "parents", `${itemPath}.parents`),
      subject: requireString(obj, "subject", { fieldPath: `${itemPath}.subject` }),
      author: requireString(obj, "author", { fieldPath: `${itemPath}.author` }),
      authoredAt: requireString(obj, "authoredAt", { fieldPath: `${itemPath}.authoredAt` }),
      refs: requireStringArray(obj, "refs", `${itemPath}.refs`),
    };
  });
}

function decodeWebHostConfigUpdate(value: unknown, fieldPath: string): DesktopWebHostConfigUpdate {
  const obj = requireObject(value, fieldPath);
  const enabled = optionalBoolean(obj, "enabled", `${fieldPath}.enabled`);
  const host = optionalString(obj, "host", { fieldPath: `${fieldPath}.host` });
  const port = optionalFiniteNumber(obj, "port", `${fieldPath}.port`);
  return {
    ...(enabled !== undefined ? { enabled } : {}),
    ...(host !== undefined ? { host } : {}),
    ...(port !== undefined ? { port } : {}),
  };
}

function decodeDreamConfigUpdate(value: unknown, fieldPath: string): DesktopDreamConfigUpdate {
  const obj = requireObject(value, fieldPath);
  const enabled = optionalBoolean(obj, "enabled", `${fieldPath}.enabled`);
  const collectorModel = decodeOptionalModelRef(obj, "collectorModel", {
    allowEmpty: true,
    fieldPath: `${fieldPath}.collectorModel`,
  });
  const clearCollectorModel = optionalBoolean(
    obj,
    "clearCollectorModel",
    `${fieldPath}.clearCollectorModel`,
  );
  const debugMode = optionalBoolean(obj, "debugMode", `${fieldPath}.debugMode`);
  return {
    ...(enabled !== undefined ? { enabled } : {}),
    ...(collectorModel !== undefined ? { collectorModel } : {}),
    ...(clearCollectorModel !== undefined ? { clearCollectorModel } : {}),
    ...(debugMode !== undefined ? { debugMode } : {}),
  };
}

function decodeEnabledToggleObject(value: unknown, fieldPath: string): { enabled?: boolean } {
  const obj = requireObject(value, fieldPath);
  const enabled = optionalBoolean(obj, "enabled", `${fieldPath}.enabled`);
  return enabled !== undefined ? { enabled } : {};
}

function decodeAgentsConfigUpdate(value: unknown, fieldPath: string): DesktopAgentsConfigUpdate {
  const obj = requireObject(value, fieldPath);
  const lsp =
    obj.lsp !== undefined ? decodeEnabledToggleObject(obj.lsp, `${fieldPath}.lsp`) : undefined;
  const codeCompletion =
    obj.codeCompletion !== undefined
      ? decodeEnabledToggleObject(obj.codeCompletion, `${fieldPath}.codeCompletion`)
      : undefined;
  const providerTools =
    obj.providerTools !== undefined
      ? decodeEnabledToggleObject(obj.providerTools, `${fieldPath}.providerTools`)
      : undefined;
  const webFetch =
    obj.webFetch !== undefined
      ? decodeEnabledToggleObject(obj.webFetch, `${fieldPath}.webFetch`)
      : undefined;
  let attribution: DesktopAgentsConfigUpdate["attribution"];
  if (obj.attribution !== undefined) {
    const attrObj = requireObject(obj.attribution, `${fieldPath}.attribution`);
    const commit =
      attrObj.commit !== undefined
        ? decodeEnabledToggleObject(attrObj.commit, `${fieldPath}.attribution.commit`)
        : undefined;
    const pr =
      attrObj.pr !== undefined
        ? decodeEnabledToggleObject(attrObj.pr, `${fieldPath}.attribution.pr`)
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

/**
 * Decodes `POST /api/config` into `UpdateConfigRequest`.
 * Note: legacy `planMode`, `apiBase`, and `apiKey` are intentionally neither decoded nor forwarded;
 * provider endpoints and credentials are mutated exclusively through Provider Host RPCs.
 */
export function decodeUpdateConfigRequest(body: unknown): UpdateConfigRequest {
  const obj = requireObject(body);
  const activeModel = decodeModelRef(obj.activeModel, "activeModel", { allowEmpty: true });
  const imageGenerationModel = decodeOptionalModelRef(obj, "imageGenerationModel", {
    allowEmpty: true,
  });
  const videoGenerationModel = decodeOptionalModelRef(obj, "videoGenerationModel", {
    allowEmpty: true,
  });
  const secondaryLanguageModel = decodeOptionalModelRef(obj, "secondaryLanguageModel", {
    allowEmpty: true,
  });
  const reasoningEffort = optionalEnum(obj, "reasoningEffort", EFFORT_TOKENS);
  const effort = optionalEnum(obj, "effort", EFFORT_TOKENS);
  const reasoningMode = optionalString(obj, "reasoningMode");
  const thinkingEnabled = optionalBoolean(obj, "thinkingEnabled");
  const serviceTier = optionalNullableString(obj, "serviceTier");
  const uiLocale = optionalString(obj, "uiLocale");
  const translucency = optionalEnum(obj, "translucency", TRANSLUCENCY_PREFERENCES);
  const systemNotifications = optionalBoolean(obj, "systemNotifications");
  const trayIcon = optionalBoolean(obj, "trayIcon");
  const onboardingCompleted = optionalBoolean(obj, "onboardingCompleted");
  const agentMode = optionalEnum(obj, "agentMode", DESKTOP_AGENT_MODES);
  const webHost =
    obj.webHost !== undefined ? decodeWebHostConfigUpdate(obj.webHost, "webHost") : undefined;
  const dreams =
    obj.dreams !== undefined ? decodeDreamConfigUpdate(obj.dreams, "dreams") : undefined;
  const agents =
    obj.agents !== undefined ? decodeAgentsConfigUpdate(obj.agents, "agents") : undefined;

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
