import type { ToolAgentEnabledSkillCatalogEntry } from "@spiritagent/agent-core";

export interface AcpServerConfig {
  /** Workspace root path (default: process.cwd()) */
  workspaceRoot: string;
  /** Shared data directory, defaulting to the build's product directory under the user home. */
  spiritDataDir: string;
}

export interface AcpSessionState {
  readonly sessionId: string;
  workspaceRoot: string;
  workspaceBinding: "project" | "none";
  enabledSkillCatalog: ToolAgentEnabledSkillCatalogEntry[];
}
