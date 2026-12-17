import type { ToolAgentEnabledSkillCatalogEntry } from "@spiritagent/agent-core";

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
  /** Skill catalog entries discovered at session open/load */
  enabledSkillCatalog: ToolAgentEnabledSkillCatalogEntry[];
}
