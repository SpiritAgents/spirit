import { loadToggleState, type HostToggleState } from "@spiritagent/config/toggle-state";
import { product } from "@spiritagent/product";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import { validateSkillName } from "@spiritagent/extension-toolkit";

import {
  parseSkillFrontmatterFields,
  SKILL_FILE_NAME,
  SKILLS_DIR_NAME,
  splitSkillFrontmatter,
} from "./skill-paths.js";

export { validateSkillName } from "@spiritagent/extension-toolkit";
import {
  AGENTS_DIR_NAME,
  SPIRIT_DIR_NAME,
  USER_RULE_FILE_NAME,
  WORKSPACE_RULE_FILE_NAME,
  WORKSPACE_SPIRIT_RULE_FILE_NAME,
  resolveInstructionPaths,
  stablePathId,
  type InstructionDiscoveryContext,
} from "./storage.js";

const RULE_PREVIEW_MAX_LINES = 8;
const RULE_PREVIEW_MAX_CHARS = 1_200;
const SKILL_PREVIEW_MAX_LINES = 8;
const SKILL_PREVIEW_MAX_CHARS = 1_200;
const SKILL_SCAN_CONCURRENCY = 16;

function isMissingFsError(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return false;
  }
  const code = (error as { code?: unknown }).code;
  return code === "ENOENT" || code === "ENOTDIR";
}

async function mapConcurrent<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) {
    return [];
  }
  const results = Array.from<R>({ length: items.length });
  let nextIndex = 0;
  const workerCount = Math.min(concurrency, items.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (true) {
        const index = nextIndex;
        nextIndex += 1;
        if (index >= items.length) {
          break;
        }
        results[index] = await fn(items[index]!);
      }
    }),
  );
  return results;
}

export type HostRuleScope = "workspace" | "user" | "extension";
export type HostSkillScope = "workspace" | "user" | "extension";
export type HostSkillRootKind = "workspaceSpirit" | "workspaceAgents" | "user" | "userAgents";

export type HostRuleRootKind = HostSkillRootKind;

export interface HostRuleSource {
  id: string;
  scope: HostRuleScope;
  rootKind: HostRuleRootKind;
  title: string;
  shortLabel: string;
  path: string;
}

export interface HostRulePreview {
  excerpt: string;
}

export interface HostRuleEntry {
  source: HostRuleSource;
  exists: boolean;
  enabled: boolean;
  content?: string;
  preview?: HostRulePreview;
}

export interface HostEnabledRule {
  id: string;
  scope: HostRuleScope;
  title: string;
  path: string;
  content: string;
}

export interface HostRuleDiscoveryResult {
  discovered: number;
  enabled: number;
  enabledRules: HostEnabledRule[];
  /** All discovered entries (including ones not yet created), for listing in host settings pages. */
  entries: readonly HostRuleEntry[];
}

export interface HostSkillSource {
  id: string;
  scope: HostSkillScope;
  rootKind: HostSkillRootKind;
  name: string;
  description: string;
  shortLabel: string;
  path: string;
}

export interface HostSkillPreview {
  excerpt: string;
}

export interface HostSkillEntry {
  source: HostSkillSource;
  enabled: boolean;
  content: string;
  preview: HostSkillPreview;
}

export interface HostEnabledSkillCatalogEntry {
  id: string;
  scope: HostSkillScope;
  name: string;
  description: string;
  path: string;
}

export interface HostSkillDiscoveryResult {
  discovered: number;
  enabled: number;
  enabledSkillCatalog: HostEnabledSkillCatalogEntry[];
  /** All discovered entries (including ones not enabled), for listing in host settings pages. */
  entries: readonly HostSkillEntry[];
}

export interface HostInstructionMetadataSummary {
  rules: HostRuleDiscoveryResult;
  skills: HostSkillDiscoveryResult;
}

export interface LoadHostInstructionMetadataOptions {
  log?: (message: string) => void;
}

interface ParsedSkillDocument {
  name: string;
  description: string;
  body: string;
}

export async function loadHostInstructionMetadata(
  context: InstructionDiscoveryContext,
  options: LoadHostInstructionMetadataOptions = {},
): Promise<HostInstructionMetadataSummary> {
  const [rules, skills] = await Promise.all([
    loadRuleDiscoveryResult(context),
    loadSkillDiscoveryResult(context, options.log),
  ]);

  return {
    rules,
    skills,
  };
}

function includesWorkspaceScope(context: InstructionDiscoveryContext): boolean {
  return context.includeWorkspaceScope !== false;
}

export async function discoverRuleEntries(
  context: InstructionDiscoveryContext,
  state?: HostToggleState,
): Promise<HostRuleEntry[]> {
  const paths = resolveInstructionPaths(context);
  const loadedState = state ?? (await loadToggleState(paths.rulesStateFile));
  const overrides = loadedState.enabledOverrides ?? {};
  const workspaceSources = includesWorkspaceScope(context)
    ? [
        buildRuleSource(
          paths.workspaceSpiritRuleFile,
          "workspace",
          "workspaceSpirit",
          `Workspace ${product.name} Rules`,
          WORKSPACE_SPIRIT_RULE_FILE_NAME.replace(/\\/gu, "/"),
        ),
        buildRuleSource(
          paths.workspaceAgentsRuleFile,
          "workspace",
          "workspaceAgents",
          "Workspace AGENTS rules",
          WORKSPACE_RULE_FILE_NAME,
        ),
      ]
    : [];
  const sources = await Promise.all([
    ...workspaceSources,
    buildRuleSource(paths.userRuleFile, "user", "user", "User rules", USER_RULE_FILE_NAME),
    buildRuleSource(
      paths.userAgentsRuleFile,
      "user",
      "userAgents",
      "User AGENTS rules",
      `~/${AGENTS_DIR_NAME}/${WORKSPACE_RULE_FILE_NAME}`,
    ),
  ]);

  return Promise.all(
    sources.map(async (source) => {
      let content: string;
      try {
        content = await readFile(source.path, "utf8");
      } catch (error) {
        if (isMissingFsError(error)) {
          return {
            source,
            exists: false,
            enabled: overrides[source.id] ?? false,
          } satisfies HostRuleEntry;
        }
        throw error;
      }

      return {
        source,
        exists: true,
        enabled: overrides[source.id] ?? true,
        content,
        preview: buildPreview(content, RULE_PREVIEW_MAX_LINES, RULE_PREVIEW_MAX_CHARS),
      } satisfies HostRuleEntry;
    }),
  );
}

export function enabledRules(entries: readonly HostRuleEntry[]): HostEnabledRule[] {
  return entries
    .filter((entry) => entry.exists && entry.enabled && entry.content !== undefined)
    .map((entry) => ({
      id: entry.source.id,
      scope: entry.source.scope,
      title: entry.source.title,
      path: entry.source.path,
      content: entry.content!,
    }));
}

export async function loadRuleDiscoveryResult(
  context: InstructionDiscoveryContext,
): Promise<HostRuleDiscoveryResult> {
  const entries = await discoverRuleEntries(context);
  const enabledRulesResult = enabledRules(entries);
  return {
    discovered: entries.filter((entry) => entry.exists).length,
    enabled: enabledRulesResult.length,
    enabledRules: enabledRulesResult,
    entries,
  };
}

export async function discoverSkillEntries(
  context: InstructionDiscoveryContext,
  state?: HostToggleState,
  log?: (message: string) => void,
): Promise<HostSkillEntry[]> {
  const paths = resolveInstructionPaths(context);
  const loadedState = state ?? (await loadToggleState(paths.skillsStateFile));
  const overrides = loadedState.enabledOverrides ?? {};
  const roots = [
    ...(includesWorkspaceScope(context)
      ? [
          {
            rootPath: paths.workspaceSpiritSkillsDir,
            scope: "workspace" as const,
            rootKind: "workspaceSpirit" as const,
          },
          {
            rootPath: paths.workspaceAgentsSkillsDir,
            scope: "workspace" as const,
            rootKind: "workspaceAgents" as const,
          },
        ]
      : []),
    {
      rootPath: paths.userSkillsDir,
      scope: "user" as const,
      rootKind: "user" as const,
    },
    {
      rootPath: paths.userAgentsSkillsDir,
      scope: "user" as const,
      rootKind: "userAgents" as const,
    },
  ];

  const rootResults = await Promise.all(
    roots.map((root) =>
      discoverSkillsInRoot(root.rootPath, root.scope, root.rootKind, overrides, log !== undefined),
    ),
  );

  const discovered = new Map<string, HostSkillEntry>();
  for (const { entries, logs } of rootResults) {
    if (log) {
      for (const message of logs) {
        log(message);
      }
    }
    for (const entry of entries) {
      const existing = discovered.get(entry.source.name);
      if (existing) {
        log?.(
          `[skills] shadowed skill name=${entry.source.name} kept=${existing.source.path} ignored=${entry.source.path}`,
        );
        continue;
      }

      discovered.set(entry.source.name, entry);
    }
  }

  return [...discovered.values()].sort((left, right) => {
    return (
      scopeRank(left.source.scope) - scopeRank(right.source.scope) ||
      left.source.name.localeCompare(right.source.name) ||
      left.source.path.localeCompare(right.source.path)
    );
  });
}

export function enabledSkillCatalog(
  entries: readonly HostSkillEntry[],
): HostEnabledSkillCatalogEntry[] {
  return entries
    .filter((entry) => entry.enabled)
    .map((entry) => ({
      id: entry.source.id,
      scope: entry.source.scope,
      name: entry.source.name,
      description: entry.source.description,
      path: entry.source.path,
    }));
}

export async function loadSkillDiscoveryResult(
  context: InstructionDiscoveryContext,
  log?: (message: string) => void,
): Promise<HostSkillDiscoveryResult> {
  const entries = await discoverSkillEntries(context, undefined, log);
  const enabledSkillCatalogResult = enabledSkillCatalog(entries);
  return {
    discovered: entries.length,
    enabled: enabledSkillCatalogResult.length,
    enabledSkillCatalog: enabledSkillCatalogResult,
    entries,
  };
}

async function buildRuleSource(
  filePath: string,
  scope: HostRuleScope,
  rootKind: HostRuleRootKind,
  title: string,
  shortLabel: string,
): Promise<HostRuleSource> {
  return {
    id: await stablePathId(filePath),
    scope,
    rootKind,
    title,
    shortLabel,
    path: filePath,
  };
}

async function discoverSkillsInRoot(
  rootPath: string,
  scope: HostSkillScope,
  rootKind: HostSkillRootKind,
  overrides: Record<string, boolean>,
  collectLogs: boolean,
): Promise<{ entries: HostSkillEntry[]; logs: string[] }> {
  const logs: string[] = [];
  let directoryEntries;
  try {
    directoryEntries = await readdir(rootPath, { withFileTypes: true });
  } catch (error) {
    const code =
      typeof error === "object" && error !== null && "code" in error
        ? (error as { code?: unknown }).code
        : undefined;
    if (code !== "ENOENT" && collectLogs) {
      logs.push(`[skills] scan root is not a directory: ${rootPath}`);
    }
    return { entries: [], logs };
  }

  const directories = directoryEntries
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(rootPath, entry.name))
    .sort((left, right) => left.localeCompare(right));

  const perDirResults = await mapConcurrent(
    directories,
    SKILL_SCAN_CONCURRENCY,
    async (skillDir) => {
      const skillPath = path.join(skillDir, SKILL_FILE_NAME);
      const dirLogs: string[] = [];
      let raw: string;
      let id: string;
      try {
        [raw, id] = await Promise.all([readFile(skillPath, "utf8"), stablePathId(skillPath)]);
      } catch (error) {
        if (isMissingFsError(error)) {
          return { entry: undefined, logs: dirLogs };
        }
        throw error;
      }

      const parsed = parseSkillDocumentRaw(skillPath, raw, collectLogs ? dirLogs : undefined);
      if (!parsed) {
        return { entry: undefined, logs: dirLogs };
      }

      const source = {
        id,
        scope,
        rootKind,
        name: parsed.name,
        description: parsed.description,
        shortLabel: shortLabelForSkill(rootKind, parsed.name),
        path: skillPath,
      } satisfies HostSkillSource;
      return {
        entry: {
          source,
          enabled: overrides[source.id] ?? true,
          content: parsed.body,
          preview: buildPreview(parsed.body, SKILL_PREVIEW_MAX_LINES, SKILL_PREVIEW_MAX_CHARS),
        } satisfies HostSkillEntry,
        logs: dirLogs,
      };
    },
  );

  const entries: HostSkillEntry[] = [];
  for (const item of perDirResults) {
    if (collectLogs && item.logs.length > 0) {
      logs.push(...item.logs);
    }
    if (item.entry) {
      entries.push(item.entry);
    }
  }

  return { entries, logs };
}

function parseSkillDocumentRaw(
  filePath: string,
  raw: string,
  logs?: string[],
): ParsedSkillDocument | undefined {
  const split = splitSkillFrontmatter(raw);
  if (!split) {
    logs?.push(`[skills] skipped missing frontmatter path=${filePath}`);
    return undefined;
  }

  const parsed = parseSkillFrontmatterFields(split.frontmatter);
  const name = parsed.name?.trim();
  if (!name) {
    logs?.push(`[skills] skipped missing name path=${filePath}`);
    return undefined;
  }

  const description = parsed.description?.trim();
  if (!description) {
    logs?.push(`[skills] skipped missing description path=${filePath}`);
    return undefined;
  }

  const nameError = validateSkillName(name);
  if (nameError) {
    logs?.push(`[skills] non-conforming name path=${filePath} name=${name} warning=${nameError}`);
  }

  const directoryName = path.basename(path.dirname(filePath));
  if (directoryName !== name) {
    logs?.push(
      `[skills] name-directory mismatch path=${filePath} name=${name} directory=${directoryName}`,
    );
  }

  return {
    name,
    description,
    body: split.body.trim(),
  };
}

function shortLabelForSkill(rootKind: HostSkillRootKind, skillName: string): string {
  switch (rootKind) {
    case "workspaceSpirit":
      return `${SPIRIT_DIR_NAME}/${SKILLS_DIR_NAME}/${skillName}/${SKILL_FILE_NAME}`;
    case "workspaceAgents":
      return `${AGENTS_DIR_NAME}/${SKILLS_DIR_NAME}/${skillName}/${SKILL_FILE_NAME}`;
    case "user":
      return `${SKILLS_DIR_NAME}/${skillName}/${SKILL_FILE_NAME}`;
    case "userAgents":
      return `~/${AGENTS_DIR_NAME}/${SKILLS_DIR_NAME}/${skillName}/${SKILL_FILE_NAME}`;
  }
}

function scopeRank(scope: HostSkillScope): number {
  return scope === "workspace" ? 0 : 1;
}

function countCodePoints(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        i += 1;
      }
    }
    count += 1;
  }
  return count;
}

function buildPreview(content: string, maxLines: number, maxChars: number): HostRulePreview {
  const excerptLines: string[] = [];
  let usedChars = 0;
  let cursor = 0;
  let lineIndex = 0;

  while (lineIndex < maxLines) {
    const newlineIdx = content.indexOf("\n", cursor);
    const rawEnd = newlineIdx === -1 ? content.length : newlineIdx;
    const lineEnd = rawEnd > cursor && content.charCodeAt(rawEnd - 1) === 13 ? rawEnd - 1 : rawEnd;
    const line = content.slice(cursor, lineEnd);

    const lineChars = countCodePoints(line);
    const separator = excerptLines.length === 0 ? 0 : 1;
    if (usedChars + separator + lineChars > maxChars) {
      const remaining = Math.max(0, maxChars - usedChars - separator);
      if (remaining > 0) {
        excerptLines.push(truncateChars(line, remaining));
      }
      break;
    }

    excerptLines.push(line);
    usedChars += separator + lineChars;
    lineIndex += 1;

    if (newlineIdx === -1) {
      break;
    }
    cursor = newlineIdx + 1;
  }

  return {
    excerpt: excerptLines.join("\n").trimEnd(),
  };
}

function truncateChars(text: string, count: number): string {
  if (count <= 0) {
    return "";
  }

  let seen = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (seen === count) {
      return `${text.slice(0, i)}…`;
    }
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        i += 1;
      }
    }
    seen += 1;
  }

  return text;
}
