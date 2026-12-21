import { formatTitleFromId } from "@spiritagent/api/display-title";
import { WELL_KNOWN_CASING_OVERRIDES } from "@spiritagent/api/well-known-casing";
import type { RichSegment } from "./composer-segment-model.js";
import { isComposerPlainEmpty } from "./composer-segment-model.js";
import { skillContextText } from "./skill-wire-text.js";
import type { ComposerSkillListItem } from "./types.js";

export type SlashActionKind = "export-session" | "compact" | "fork" | "side-chat" | "skill";

export interface SlashAction {
  id: string;
  alias: string;
  name: string;
  description?: string;
  descriptionKey?: string;
  kind: SlashActionKind;
  /** Extra slash prefixes for suggestion search only; not shown in menu UI. */
  searchAliases?: readonly string[];
}

export function skillSlashAlias(skillName: string): string {
  return `/${skillName}`;
}

/** Accept both skill names and stored slash aliases. Keep the original alias for invocation. */
export function formatSkillTitle(nameOrAlias: string): string {
  return formatTitleFromId(nameOrAlias, { casingOverrides: WELL_KNOWN_CASING_OVERRIDES });
}

export const EXPORT_SESSION_SLASH_ALIAS = "/export-session";
export const COMPACT_SLASH_ALIAS = "/compact";
export const FORK_SLASH_ALIAS = "/fork";
export const SIDE_CHAT_SLASH_ALIAS = "/side";
export const SIDE_CHAT_SLASH_SEARCH_ALIASES = ["/btw"] as const;

export const STATIC_SLASH_COMMANDS: readonly SlashAction[] = [
  {
    id: "command:export-session",
    alias: EXPORT_SESSION_SLASH_ALIAS,
    name: "Export Session",
    descriptionKey: "slash.exportSession",
    kind: "export-session",
  },
  {
    id: "command:compact",
    alias: COMPACT_SLASH_ALIAS,
    name: "Compact",
    descriptionKey: "slash.compact",
    kind: "compact",
  },
  {
    id: "command:fork",
    alias: FORK_SLASH_ALIAS,
    name: "Fork",
    descriptionKey: "slash.fork",
    kind: "fork",
  },
  {
    id: "command:side-chat",
    alias: SIDE_CHAT_SLASH_ALIAS,
    name: "Side",
    descriptionKey: "slash.sideChat",
    kind: "side-chat",
    searchAliases: SIDE_CHAT_SLASH_SEARCH_ALIASES,
  },
] as const;

export function buildSlashActions(
  query: string | undefined,
  skills: readonly Pick<ComposerSkillListItem, "id" | "name" | "description" | "enabled">[] = [],
): SlashAction[] {
  if (!query) {
    return [];
  }

  // Typed spaces also match word separators in aliases such as /export-session.
  const spaced = /\s/u.test(query);
  const normalize = (value: string) =>
    (spaced ? value.replace(/[-_\s]+/gu, " ") : value).toLowerCase();
  const prefix = normalize(query);
  const matches = (alias: string) => normalize(alias).startsWith(prefix);
  const actions: SlashAction[] = [
    ...STATIC_SLASH_COMMANDS,
    ...skills
      .filter((skill) => skill.enabled)
      .map((skill) => ({
        id: skill.id,
        alias: skillSlashAlias(skill.name),
        name: formatSkillTitle(skill.name),
        description: skill.description,
        kind: "skill" as const,
      })),
  ];
  return actions.filter(
    (item) => matches(item.alias) || matches(`/${item.name}`) || item.searchAliases?.some(matches),
  );
}

export function isExportSessionSlashInput(input: string): boolean {
  return input.trim() === EXPORT_SESSION_SLASH_ALIAS;
}

export function isCompactSlashInput(input: string): boolean {
  return input.trim() === COMPACT_SLASH_ALIAS;
}

/** Composer holds only a `/compact` skill chip (no extra text or attachments). */
export function isCompactSlashComposerSegments(segs: readonly RichSegment[]): boolean {
  let compactSkill = false;
  let hasOtherContent = false;

  for (const seg of segs) {
    if (seg.kind === "skill") {
      if (seg.alias === COMPACT_SLASH_ALIAS) {
        compactSkill = true;
      } else {
        hasOtherContent = true;
      }
      continue;
    }
    if (seg.kind === "text") {
      if (!isComposerPlainEmpty(seg.value)) {
        hasOtherContent = true;
      }
      continue;
    }
    hasOtherContent = true;
  }

  return compactSkill && !hasOtherContent;
}

export function isCompactSlashComposerRequest(
  text: string,
  skillChipAliases: readonly string[] = [],
): boolean {
  if (isCompactSlashInput(text)) {
    return true;
  }
  return (
    skillChipAliases.length === 1 &&
    skillChipAliases[0] === COMPACT_SLASH_ALIAS &&
    text.trim() === skillContextText(COMPACT_SLASH_ALIAS).trim()
  );
}
