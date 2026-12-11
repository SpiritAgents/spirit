import { type ToolAgentActiveSkill, type ToolAgentBasicInfo } from "@spiritagent/agent-core";
import { resolveTranscriptSessionDir } from "../transcript.js";

import { spiritDataDir } from "./storage.js";
import type { DesktopToolExecutor } from "./tool-executor.js";

export type { RemoteDesktopRuntime as DesktopHostRuntime } from "./remote-runtime.js";

export function buildDesktopRuntimeBasicInfo(
  workspaceRoot: string,
  toolExecutor: DesktopToolExecutor,
  gitBranch?: string,
  sessionId?: string,
): ToolAgentBasicInfo {
  const shell = toolExecutor.toolDefinitionEnvironment();
  const normalizedGitBranch = gitBranch?.trim();
  const normalizedSessionId = sessionId?.trim();
  const sessionTranscript = normalizedSessionId
    ? resolveTranscriptSessionDir(spiritDataDir(), normalizedSessionId)
    : undefined;
  return {
    workspaceRoot,
    ...(normalizedGitBranch ? { gitBranch: normalizedGitBranch } : {}),
    ...(sessionTranscript ? { sessionTranscript } : {}),
    terminal: shell.shellDisplayName,
    system: toolExecutor.operatingSystemInfo(),
    host: { kind: "Desktop" },
  };
}

export function cloneActiveSkills(skills: ToolAgentActiveSkill[]): ToolAgentActiveSkill[] {
  return skills.map((skill) => ({
    ...skill,
    resources: skill.resources.map((resource) => ({ ...resource })),
  }));
}
