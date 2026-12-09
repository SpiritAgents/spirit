import type {
  AskQuestionsResult as RuntimeAskQuestionsResult,
  ChatArchive,
  RuntimePendingQuestions,
} from "@spiritagent/agent-core";
import { cloneLlmMessageContent, cloneLlmProviderState } from "@spiritagent/agent-core";

import i18n from "../lib/i18n-host.js";
import type {
  AskQuestionsResult,
  DesktopClientHost,
  DesktopDreamCollectorSnapshot,
  DesktopWebHostSnapshot,
  PendingQuestionsSnapshot,
} from "../types.js";
import type { DesktopToolRequest } from "./contracts.js";
import { resolveWorkspaceGroupingRoot } from "@spiritagent/workspace";
import {
  type DesktopConfigFile,
  type DesktopWebHostConfigFile,
  type DesktopWorkspaceBinding,
  mergeRecentWorkspaceRoots,
  resolveDesktopHomeDirectory,
} from "./storage.js";
import { isDesktopWebHostDeviceOnline } from "./web-host-state.js";
import { flattenProviders, resolveActiveModelProfile } from "./model-config-access.js";
import { DESKTOP_WEB_HOST_POLICY, getDesktopWebHostRuntimeStatus } from "./web-host-state.js";

export function normalizeWorkspaceRootKey(workspaceRoot: string): string {
  return workspaceRoot.replace(/\\/g, "/").replace(/\/+$/g, "").toLowerCase();
}

export function sameWorkspaceRoot(left: string, right: string): boolean {
  return normalizeWorkspaceRootKey(left) === normalizeWorkspaceRootKey(right);
}

export function basicInfoHostFromClientHost(
  clientHost: DesktopClientHost | undefined,
): { kind: "Web"; url: string } | undefined {
  if (!clientHost || clientHost.kind !== "web") {
    return undefined;
  }
  const url = clientHost.pageUrl.trim();
  if (!url) {
    return undefined;
  }
  return { kind: "Web", url };
}

/** Sessions whose cwd is the user home directory are "unbound" (no project workspace). */
export function isNoWorkspaceSessionRoot(workspaceRoot: string): boolean {
  return sameWorkspaceRoot(workspaceRoot, resolveDesktopHomeDirectory());
}

export function resolveWorkspaceBindingForRequestedRoot(input: {
  requestedWorkspaceRoot?: string;
  explicitBinding?: DesktopWorkspaceBinding;
  previousBinding: DesktopWorkspaceBinding;
  persistedBinding: DesktopWorkspaceBinding;
}): DesktopWorkspaceBinding {
  if (input.explicitBinding === "none") {
    return "none";
  }
  if (input.explicitBinding === "project") {
    return "project";
  }
  if (!input.requestedWorkspaceRoot?.trim()) {
    return input.previousBinding;
  }
  if (isNoWorkspaceSessionRoot(input.requestedWorkspaceRoot)) {
    return "none";
  }
  return "project";
}

export function deriveWorkspaceLabel(workspaceRoot: string): string {
  const normalized = workspaceRoot.replace(/\\/g, "/").replace(/\/+$/g, "");
  const lastSlash = normalized.lastIndexOf("/");
  return lastSlash >= 0 ? normalized.slice(lastSlash + 1) || normalized : normalized;
}

export function buildAvailableWorkspaces(
  currentWorkspaceRoot: string,
  recentWorkspaces?: string[],
  workspaceBinding: DesktopWorkspaceBinding = "project",
) {
  const homeKey = normalizeWorkspaceRootKey(resolveDesktopHomeDirectory());
  const merged =
    workspaceBinding === "none"
      ? (recentWorkspaces ?? [])
      : mergeRecentWorkspaceRoots(
          recentWorkspaces,
          resolveWorkspaceGroupingRoot(currentWorkspaceRoot),
        );
  const seen = new Set<string>();
  const items: Array<{ path: string; label: string }> = [];
  for (const workspaceRoot of merged) {
    const groupingRoot = resolveWorkspaceGroupingRoot(workspaceRoot);
    const key = normalizeWorkspaceRootKey(groupingRoot);
    if (key === homeKey) {
      continue;
    }
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    items.push({
      path: groupingRoot,
      label: deriveWorkspaceLabel(groupingRoot),
    });
  }
  return items;
}

export function cloneDesktopConfig(config: DesktopConfigFile): DesktopConfigFile {
  return JSON.parse(JSON.stringify(config)) as DesktopConfigFile;
}

export function sameDreamCollectorSnapshot(
  left: DesktopDreamCollectorSnapshot,
  right: DesktopDreamCollectorSnapshot,
): boolean {
  return (
    left.state === right.state &&
    left.lastRunAtUnixMs === right.lastRunAtUnixMs &&
    left.lastSuccessAtUnixMs === right.lastSuccessAtUnixMs &&
    left.lastError === right.lastError &&
    left.pendingCount === right.pendingCount &&
    left.processedCount === right.processedCount &&
    left.backoffUntilUnixMs === right.backoffUntilUnixMs
  );
}

export function buildWebHostSnapshot(config: DesktopWebHostConfigFile): DesktopWebHostSnapshot {
  const runtimeStatus = getDesktopWebHostRuntimeStatus();
  const status = config.enabled
    ? {
        ...runtimeStatus,
        host: runtimeStatus.host || config.host,
        port: runtimeStatus.port || config.port,
      }
    : {
        state: "disabled" as const,
        host: config.host,
        port: config.port,
      };

  return {
    config: {
      enabled: config.enabled,
      host: config.host,
      port: config.port,
      hasCompletedPairing: config.hasCompletedPairing,
    },
    status,
    policy: DESKTOP_WEB_HOST_POLICY,
    devices: config.devices.map((device) => ({
      id: device.id,
      name: device.name,
      ...(device.customName ? { customName: true } : {}),
      createdAt: device.createdAt,
      ...(device.lastConnectedAt ? { lastConnectedAt: device.lastConnectedAt } : {}),
      ...(device.lastUserAgent ? { lastUserAgent: device.lastUserAgent } : {}),
      ...(device.lastIp ? { lastIp: device.lastIp } : {}),
      status: isDesktopWebHostDeviceOnline(device.id) ? "online" : "offline",
    })),
    ...(config.pendingPairing ? { pendingPairing: config.pendingPairing } : {}),
  };
}

/** The active model's materialized apiBase (config is the only truth; nothing is re-derived). */
export function currentApiBase(config: DesktopConfigFile): string {
  const profile = resolveActiveModelProfile(config) ?? flattenProviders(config)[0];
  return profile?.apiBase ?? "";
}

export function cloneArchiveHistory(history: ChatArchive["llmHistory"]): ChatArchive["llmHistory"] {
  return history.map((message) => {
    if (Array.isArray(message.content)) {
      return {
        role: message.role,
        content: cloneLlmMessageContent(message.content),
        ...("toolCallId" in message && typeof message.toolCallId === "string"
          ? { toolCallId: message.toolCallId }
          : {}),
        ...("toolCalls" in message && Array.isArray(message.toolCalls)
          ? {
              toolCalls: message.toolCalls.map((toolCall) => ({
                id: toolCall.id,
                name: toolCall.name,
                argumentsJson: toolCall.argumentsJson,
              })),
            }
          : {}),
        ...("providerState" in message &&
        typeof message.providerState === "object" &&
        message.providerState !== null
          ? { providerState: cloneLlmProviderState(message.providerState) }
          : {}),
      };
    }

    return {
      role: message.role,
      content: message.content,
      imagePaths: [...(("imagePaths" in message ? message.imagePaths : []) ?? [])],
      videoPaths: [
        ...(("videoPaths" in message && Array.isArray(message.videoPaths)
          ? message.videoPaths
          : []) ?? []),
      ],
      ...("toolCallId" in message && typeof message.toolCallId === "string"
        ? { toolCallId: message.toolCallId }
        : {}),
      ...("toolCalls" in message && Array.isArray(message.toolCalls)
        ? {
            toolCalls: message.toolCalls.map((toolCall) => ({
              id: toolCall.id,
              name: toolCall.name,
              argumentsJson: toolCall.argumentsJson,
            })),
          }
        : {}),
      ...("providerState" in message &&
      typeof message.providerState === "object" &&
      message.providerState !== null
        ? { providerState: cloneLlmProviderState(message.providerState) }
        : {}),
    };
  });
}

export function cloneArchiveSubagentSessions(
  sessions: NonNullable<ChatArchive["subagentSessions"]>,
): NonNullable<ChatArchive["subagentSessions"]> {
  return sessions.map((entry) => ({
    summary: { ...entry.summary },
    llmHistory: cloneArchiveHistory(entry.llmHistory),
  }));
}

export function toRuntimeAskQuestionsResult(result: AskQuestionsResult): RuntimeAskQuestionsResult {
  if (result.status === "skipped") {
    return { status: "skipped" };
  }

  return {
    status: "answered",
    answers: result.answers ?? [],
  };
}

export function mapPendingQuestions(
  pending: RuntimePendingQuestions<DesktopToolRequest>,
): PendingQuestionsSnapshot {
  return {
    ...(pending.requestId ? { requestId: pending.requestId } : {}),
    toolCallId: pending.toolCallId,
    toolName: pending.toolName,
    request: {
      ...(pending.questions.title ? { title: pending.questions.title } : {}),
      questions: pending.questions.questions.map((question) => ({
        id: question.id,
        title: question.title,
        allowMultiple: question.allowMultiple === true,
        options: (question.options ?? []).map((option) => ({
          id: option.id,
          label: option.label,
          ...(option.summary ? { summary: option.summary } : {}),
        })),
      })),
    },
  };
}

export function formatYamlScalarForSkillFrontmatter(value: string): string {
  const flat = value.replace(/\r?\n/g, " ").trim() || i18n.t("common.description");
  return `"${flat.replace(/\\/gu, "\\\\").replace(/"/gu, '\\"')}"`;
}
