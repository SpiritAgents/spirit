import type { ToolAgentEnabledSkillCatalogEntry } from "@spiritagent/agent-core";
import type * as schema from "@agentclientprotocol/sdk";

// --- ACP Available Commands ---

/**
 * Converts enabled skill catalog entries into ACP AvailableCommand entries
 * for the `available_commands_update` notification.
 */
export function buildAvailableCommands(
  catalog: ToolAgentEnabledSkillCatalogEntry[],
): schema.AvailableCommand[] {
  return catalog.map((entry) => ({
    name: entry.name,
    description: entry.description,
    input: {
      hint: `optional instructions for ${entry.name}`,
    },
  }));
}

// --- Daemon Metadata Projection ---

export interface DaemonCliMetadataSkillResponse {
  skillEntries?: Array<{
    enabled?: boolean;
    source: ToolAgentEnabledSkillCatalogEntry;
  }>;
  extensionSkillEntries?: Array<{
    id: string;
    name: string;
    description: string;
    path: string;
  }>;
}

/**
 * Extracts the ordered enabled skill catalog from Daemon's `host.loadCliMetadata` response,
 * preserving base (workspace/user) precedence over extension-contributed skills.
 */
export function extractEnabledSkillCatalog(
  metadata: DaemonCliMetadataSkillResponse | undefined,
): ToolAgentEnabledSkillCatalogEntry[] {
  if (!metadata) {
    return [];
  }
  const catalog: ToolAgentEnabledSkillCatalogEntry[] = [];
  const claimedNames = new Set<string>();
  for (const entry of metadata.skillEntries ?? []) {
    if (!entry.enabled || !entry.source?.name) {
      continue;
    }
    claimedNames.add(entry.source.name);
    catalog.push(entry.source);
  }
  for (const extSkill of metadata.extensionSkillEntries ?? []) {
    if (!extSkill.name || claimedNames.has(extSkill.name)) {
      continue;
    }
    claimedNames.add(extSkill.name);
    catalog.push({
      id: extSkill.id,
      scope: "user",
      name: extSkill.name,
      description: extSkill.description,
      path: extSkill.path,
    });
  }
  return catalog;
}

// --- Slash Command Parsing ---

export interface ParsedSlashCommand {
  skillName: string;
  remainingText: string;
}

/**
 * Extracts a `/skill-name` prefix from prompt text.
 * Returns null if no valid slash command is found.
 *
 * Recognized pattern: `/name` at the start of the text, optionally followed
 * by a space and remaining text. The name must match `[a-z0-9-]+`.
 */
export function parseSlashCommand(text: string): ParsedSlashCommand | null {
  const trimmed = text.trimStart();
  if (!trimmed.startsWith("/")) {
    return null;
  }

  // Match: /name [rest...]
  const match = /^\/([a-z0-9](?:[a-z0-9-]*[a-z0-9])?)(?:\s+([\s\S]*))?$/u.exec(trimmed);
  if (!match) {
    return null;
  }

  return {
    skillName: match[1]!,
    remainingText: (match[2] ?? "").trim(),
  };
}
