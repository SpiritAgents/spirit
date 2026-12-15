import type { AgentMode, ToolAgentEnabledSkillCatalogEntry } from "@spiritagent/agent-core";

/**
 * ACP Server runtime paths. LLM transport and sessions are hosted by Spirit Server.
 */
export interface AcpServerConfig {
  /** Workspace root path (default: process.cwd()) */
  workspaceRoot: string;
  /** Shared data directory, defaulting to the build's product directory under the user home. */
  spiritDataDir: string;
}

/**
 * Lightweight client-side view of an attached ACP session hosted by Spirit Server.
 */
export interface AcpSessionState {
  readonly sessionId: string;
  workspaceRoot: string;
  workspaceBinding: "project" | "none";
  currentMode: AgentMode;
  /** Skill catalog entries discovered at session open/load */
  enabledSkillCatalog: ToolAgentEnabledSkillCatalogEntry[];
}

/**
 * Available ACP session modes advertised by Spirit.
 */
export const AVAILABLE_MODES = [
  { id: "agent" as const, name: "Agent", description: "Full tool access, autonomous coding" },
  { id: "plan" as const, name: "Plan", description: "Design and plan without making changes" },
  { id: "ask" as const, name: "Ask", description: "Ask permission before every change" },
  { id: "debug" as const, name: "Debug", description: "Systematic bug investigation" },
] as const;

/**
 * Maps an ACP mode ID string to an AgentMode, with fallback to 'agent'.
 */
export function normalizeModeId(modeId: string): AgentMode {
  switch (modeId) {
    case "agent":
    case "plan":
    case "ask":
    case "debug":
      return modeId;
    default:
      return "agent";
  }
}
