import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import {
  DEFAULT_HOOK_TIMEOUT_SECONDS,
  HOOK_EVENT_NAMES,
  parseHooksConfigFile,
  parseMcpConfigFile,
  type HookEventName,
  type McpConfigFile,
  type McpServerConfig,
  type McpStdioTransportConfig,
  type ResolvedHookDefinition,
} from "@spiritagent/agent-core";

import { validateSkillName } from "@spiritagent/instructions/discovery";
import {
  EXTENSION_HOOKS_CONFIG_FILE_NAME,
  EXTENSION_MCP_CONFIG_FILE_NAME,
  EXTENSION_RULE_FILE_NAME,
  EXTENSION_SKILLS_DIR_NAME,
  type HostInstalledExtension,
} from "./extensions.js";
import {
  parseSkillFrontmatterFields,
  SKILL_FILE_NAME,
  splitSkillFrontmatter,
} from "@spiritagent/instructions/skill-paths";
import { stablePathId } from "@spiritagent/instructions/storage";
import type {
  HostExtensionContributedRule,
  HostExtensionContributedSkill,
} from "@spiritagent/instructions/contributions";
import {
  assertExtensionMcpSecretSlotsDeclared,
  findExtensionMcpSecretReferences,
  resolveExtensionMcpSecretTemplate,
} from "@spiritagent/extension-toolkit";

export type { HostExtensionContributedRule, HostExtensionContributedSkill };

export interface HostExtensionContributedHook extends ResolvedHookDefinition {
  event: HookEventName;
  extensionId: string;
}

export interface HostExtensionMcpServerOwnership {
  extensionId: string;
  viewIds: string[];
  /** True only for in-process `extension`-transport MCP servers whose owning extension declared `"sessions"`. */
  sessionContext?: boolean;
}

export interface HostExtensionInstructionContributions {
  mcp: McpConfigFile;
  mcpOwnership: Record<string, HostExtensionMcpServerOwnership>;
  hooks: HostExtensionContributedHook[];
  skills: HostExtensionContributedSkill[];
  rules: HostExtensionContributedRule[];
}

export interface HostExtensionInstructionContributionOptions {
  loadSecret?: (extensionId: string, key: string) => Promise<string | undefined>;
  /**
   * Optional predicate checked for `contributes.mcp[]` entries that declare
   * `requiresProviderInstance`; when omitted or returning false, those MCP
   * servers are not exposed.
   */
  isProviderInstanceConfigured?: (extensionId: string, providerId: string) => boolean;
}

export async function collectEnabledExtensionInstructionContributions(
  extensions: readonly HostInstalledExtension[],
  log?: (message: string) => void,
  options: HostExtensionInstructionContributionOptions = {},
): Promise<HostExtensionInstructionContributions> {
  const mcp: McpConfigFile = { servers: {} };
  const mcpOwnership: Record<string, HostExtensionMcpServerOwnership> = {};
  const hooks: HostExtensionContributedHook[] = [];
  const skills: HostExtensionContributedSkill[] = [];
  const rules: HostExtensionContributedRule[] = [];
  const skillNames = new Set<string>();

  const ordered = [...extensions]
    .filter((extension) => extension.enabled)
    .sort((left, right) => left.id.localeCompare(right.id, "en"));

  for (const extension of ordered) {
    if (isDeclaredInstructionContribution(extension, "mcp")) {
      await collectExtensionMcpContribution(extension, mcp, mcpOwnership, log, options);
    }
    if (isDeclaredInstructionContribution(extension, "hooks")) {
      await collectExtensionHooksContribution(extension, hooks, log);
    }
    if (isDeclaredInstructionContribution(extension, "skills")) {
      await collectExtensionSkillsContribution(extension, skills, skillNames, log);
    }
    if (isDeclaredInstructionContribution(extension, "rules")) {
      await collectExtensionRulesContribution(extension, rules, log);
    }
  }

  return { mcp, mcpOwnership, hooks, skills, rules };
}

export interface HostExtensionMcpContributionSummary {
  name: string;
  displayName: string;
  transport: "stdio" | "http" | "extension";
  requiresProviderInstance?: string;
}

export interface HostExtensionHookContributionSummary {
  event: string;
  displayName: string;
}

export interface HostExtensionSkillContributionSummary {
  name: string;
  displayName: string;
  summary: string;
}

export interface HostExtensionRuleContributionSummary {
  displayName: string;
  summary: string;
}

export interface HostExtensionInstructionContributionSummary {
  mcp?: HostExtensionMcpContributionSummary[];
  hooks?: HostExtensionHookContributionSummary[];
  skills?: HostExtensionSkillContributionSummary[];
  rules?: HostExtensionRuleContributionSummary;
}

/** Per-extension contribution-point summary for the extension surface (告知权). Disabled packages still summarize. */
export function summarizeDeclaredExtensionContributionPoints(
  extension: HostInstalledExtension,
): HostExtensionInstructionContributionSummary | undefined {
  const summary: HostExtensionInstructionContributionSummary = {};
  const contributes = extension.manifest.contributes;
  if (contributes?.mcp?.length) summary.mcp = contributes.mcp.map((entry) => ({ ...entry }));
  if (contributes?.hooks?.length) summary.hooks = contributes.hooks.map((entry) => ({ ...entry }));
  if (contributes?.skills?.length) {
    summary.skills = contributes.skills.map((entry) => ({ ...entry }));
  }
  if (contributes?.rules) summary.rules = { ...contributes.rules };

  return Object.keys(summary).length > 0 ? summary : undefined;
}

function isDeclaredInstructionContribution(
  extension: HostInstalledExtension,
  key: "mcp" | "hooks" | "skills" | "rules",
): boolean {
  return (
    extension.manifest.contributes?.[key] !== undefined &&
    extension.manifest.requestedCapabilities?.includes(key) === true
  );
}

export interface ExtensionModelContextOptions {
  /**
   * Optional predicate checked for each declared `contributes.mcp[]` entry.
   * When provided, an extension whose only model-visible contribution is MCP
   * is included only when at least one declared MCP server is visible.
   */
  isMcpServerVisible?: (serverName: string) => boolean;
}

/** Skills, rules, MCP, hooks, or systemPrompt — not host-only UI such as desktop CSS. */
export function extensionExposesModelContext(
  extension: HostInstalledExtension,
  options?: ExtensionModelContextOptions,
): boolean {
  const capabilities = extension.manifest.requestedCapabilities ?? [];
  if (capabilities.includes("system-prompt")) {
    return true;
  }
  if (
    isDeclaredInstructionContribution(extension, "hooks") ||
    isDeclaredInstructionContribution(extension, "skills") ||
    isDeclaredInstructionContribution(extension, "rules")
  ) {
    return true;
  }
  if (!isDeclaredInstructionContribution(extension, "mcp")) {
    return false;
  }
  if (!options?.isMcpServerVisible) {
    return true;
  }
  const declaredMcp = extension.manifest.contributes?.mcp ?? [];
  return declaredMcp.some((entry) => options.isMcpServerVisible!(entry.name));
}

async function collectExtensionMcpContribution(
  extension: HostInstalledExtension,
  merged: McpConfigFile,
  ownership: Record<string, HostExtensionMcpServerOwnership>,
  log?: (message: string) => void,
  options: HostExtensionInstructionContributionOptions = {},
): Promise<void> {
  const configPath = path.join(extension.directoryPath, EXTENSION_MCP_CONFIG_FILE_NAME);
  let parsed: McpConfigFile;
  try {
    const raw = await readFile(configPath, "utf8");
    parsed = parseMcpConfigFile(JSON.parse(raw) as unknown);
  } catch (error) {
    log?.(
      `[extensions] skipped invalid ${EXTENSION_MCP_CONFIG_FILE_NAME} extension=${extension.id} path=${configPath} error=${describeError(error)}`,
    );
    return;
  }

  const declaredByName = new Map(
    (extension.manifest.contributes?.mcp ?? []).map((entry) => [entry.name, entry] as const),
  );

  for (const [name, server] of Object.entries(parsed.servers)) {
    const declared = declaredByName.get(name);
    if (declared?.requiresProviderInstance) {
      const configured =
        options.isProviderInstanceConfigured?.(extension.id, declared.requiresProviderInstance) ===
        true;
      if (!configured) {
        continue;
      }
    }
    if (name in merged.servers) {
      log?.(`[extensions] shadowed mcp server name=${name} kept=existing ignored=${extension.id}`);
      continue;
    }
    try {
      const rewritten = rewriteExtensionMcpServer(server, extension.directoryPath, {
        extensionId: extension.id,
        server: name,
      });
      merged.servers[name] = await resolveExtensionMcpServerSecrets(
        rewritten,
        extension,
        options.loadSecret,
      );
      const sessionContext =
        server.transport.type === "extension" &&
        extension.manifest.requestedCapabilities?.includes("sessions") === true;
      ownership[name] = {
        extensionId: extension.id,
        viewIds: (extension.manifest.contributes?.ui?.views ?? []).map((view) => view.id),
        ...(sessionContext ? { sessionContext: true } : {}),
      };
    } catch (error) {
      log?.(
        `[extensions] skipped mcp server name=${name} extension=${extension.id} error=${describeError(error)}`,
      );
    }
  }
}

async function resolveExtensionMcpServerSecrets(
  server: McpServerConfig,
  extension: HostInstalledExtension,
  loadSecret: HostExtensionInstructionContributionOptions["loadSecret"],
): Promise<McpServerConfig> {
  if (server.transport.type !== "http" || !server.transport.headers) {
    return server;
  }
  const declaredSlots = extension.manifest.secretSlots ?? [];
  const headers: Record<string, string> = {};
  for (const [name, template] of Object.entries(server.transport.headers)) {
    const references = findExtensionMcpSecretReferences(template);
    assertExtensionMcpSecretSlotsDeclared(template, declaredSlots);
    if (references.length > 0 && !loadSecret) {
      if (references.every((reference) => reference.optional)) {
        continue;
      }
      throw new Error("Extension secret storage is unavailable for MCP contributions.");
    }
    const resolved = await resolveExtensionMcpSecretTemplate(template, async (slot) =>
      loadSecret ? loadSecret(extension.id, slot) : undefined,
    );
    if (resolved !== undefined) {
      headers[name] = resolved;
    }
  }
  if (Object.keys(headers).length === 0) {
    const { headers: _omitted, ...transportWithoutHeaders } = server.transport;
    return { ...server, transport: transportWithoutHeaders };
  }
  return { ...server, transport: { ...server.transport, headers } };
}

function rewriteExtensionMcpServer(
  server: McpServerConfig,
  extensionRoot: string,
  target: { extensionId: string; server: string },
): McpServerConfig {
  if (server.transport.type === "extension") {
    // The extension id and name are authoritative; mcp.json cannot point at another extension.
    return { ...server, transport: { ...server.transport, ...target } };
  }
  if (server.transport.type !== "stdio") {
    return server;
  }

  const transport: McpStdioTransportConfig = {
    ...server.transport,
    command: resolveExtensionStdioCommand(extensionRoot, server.transport.command),
    cwd: resolveExtensionStdioCwd(extensionRoot, server.transport.cwd),
    ...(server.transport.args?.length
      ? { args: rewriteExtensionStdioArgs(extensionRoot, server.transport.args) }
      : {}),
  };
  return { ...server, transport };
}

function resolveExtensionStdioCommand(extensionRoot: string, command: string): string {
  const trimmed = command.trim();
  if (!trimmed.includes("/") && !trimmed.includes("\\")) {
    return trimmed;
  }
  if (path.isAbsolute(trimmed)) {
    return trimmed;
  }
  return resolveInsideExtensionRoot(extensionRoot, trimmed);
}

function rewriteExtensionStdioArgs(extensionRoot: string, args: string[]): string[] {
  return args.map((arg) => resolveExtensionStdioArg(extensionRoot, arg));
}

function resolveExtensionStdioArg(extensionRoot: string, arg: string): string {
  const trimmed = arg.trim();
  if (!trimmed || trimmed.startsWith("-") || path.isAbsolute(trimmed)) {
    return arg;
  }
  try {
    const resolved = resolveInsideExtensionRoot(extensionRoot, trimmed);
    return existsSync(resolved) ? resolved : arg;
  } catch {
    return arg;
  }
}

function resolveExtensionStdioCwd(extensionRoot: string, cwd: string | undefined): string {
  const trimmed = cwd?.trim() ?? "";
  if (!trimmed) {
    return path.resolve(extensionRoot);
  }
  if (path.isAbsolute(trimmed)) {
    return trimmed;
  }
  return resolveInsideExtensionRoot(extensionRoot, trimmed);
}

function resolveInsideExtensionRoot(extensionRoot: string, relativePath: string): string {
  const configRoot = path.resolve(extensionRoot);
  const resolved = path.resolve(configRoot, relativePath);
  const relative = path.relative(configRoot, resolved);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(`Path escapes extension directory: ${relativePath}`);
  }
  return resolved;
}

async function collectExtensionHooksContribution(
  extension: HostInstalledExtension,
  collected: HostExtensionContributedHook[],
  log?: (message: string) => void,
): Promise<void> {
  const configPath = path.join(extension.directoryPath, EXTENSION_HOOKS_CONFIG_FILE_NAME);
  try {
    const raw = await readFile(configPath, "utf8");
    const parsed = parseHooksConfigFile(JSON.parse(raw) as unknown);
    const configDir = path.resolve(extension.directoryPath);
    for (const event of HOOK_EVENT_NAMES) {
      for (const entry of parsed.hooks[event] ?? []) {
        collected.push({
          ...entry,
          event,
          extensionId: extension.id,
          scope: "extension",
          configDir,
          timeout:
            entry.timeout !== undefined && entry.timeout > 0
              ? entry.timeout
              : DEFAULT_HOOK_TIMEOUT_SECONDS,
        });
      }
    }
  } catch (error) {
    log?.(
      `[extensions] skipped invalid ${EXTENSION_HOOKS_CONFIG_FILE_NAME} extension=${extension.id} path=${configPath} error=${describeError(error)}`,
    );
  }
}

async function collectExtensionSkillsContribution(
  extension: HostInstalledExtension,
  collected: HostExtensionContributedSkill[],
  claimedNames: Set<string>,
  log?: (message: string) => void,
): Promise<void> {
  const skillsRoot = path.join(extension.directoryPath, EXTENSION_SKILLS_DIR_NAME);
  if (!existsSync(skillsRoot)) {
    log?.(
      `[extensions] skipped missing ${EXTENSION_SKILLS_DIR_NAME} directory extension=${extension.id}`,
    );
    return;
  }

  let directoryEntries;
  try {
    directoryEntries = await readdir(skillsRoot, { withFileTypes: true });
  } catch (error) {
    log?.(
      `[extensions] skipped unreadable ${EXTENSION_SKILLS_DIR_NAME} directory extension=${extension.id} error=${describeError(error)}`,
    );
    return;
  }

  const skillDirs = directoryEntries
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(skillsRoot, entry.name))
    .sort((left, right) => left.localeCompare(right));

  for (const skillDir of skillDirs) {
    const skillPath = path.join(skillDir, SKILL_FILE_NAME);
    const parsed = await parseExtensionSkillDocument(skillPath, path.basename(skillDir), log);
    if (!parsed) {
      continue;
    }
    if (claimedNames.has(parsed.name)) {
      log?.(`[extensions] shadowed skill name=${parsed.name} kept=existing ignored=${skillPath}`);
      continue;
    }
    claimedNames.add(parsed.name);
    collected.push({
      id: await stablePathId(skillPath),
      extensionId: extension.id,
      extensionName: extension.manifest.displayName,
      scope: "extension",
      name: parsed.name,
      description: parsed.description,
      path: skillPath,
      content: parsed.body,
    });
  }
}

async function parseExtensionSkillDocument(
  filePath: string,
  directoryName: string,
  log?: (message: string) => void,
): Promise<{ name: string; description: string; body: string } | undefined> {
  if (!existsSync(filePath)) {
    return undefined;
  }
  let raw: string;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (error) {
    log?.(`[extensions] skipped unreadable skill path=${filePath} error=${describeError(error)}`);
    return undefined;
  }
  const split = splitSkillFrontmatter(raw);
  if (!split) {
    log?.(`[extensions] skipped missing skill frontmatter path=${filePath}`);
    return undefined;
  }
  const parsed = parseSkillFrontmatterFields(split.frontmatter);
  const name = parsed.name?.trim();
  const description = parsed.description?.trim();
  if (!name || !description) {
    log?.(`[extensions] skipped incomplete skill frontmatter path=${filePath}`);
    return undefined;
  }
  if (validateSkillName(name) !== undefined || directoryName !== name) {
    log?.(`[extensions] skipped non-conforming skill path=${filePath} name=${name}`);
    return undefined;
  }
  return { name, description, body: split.body.trim() };
}

async function collectExtensionRulesContribution(
  extension: HostInstalledExtension,
  collected: HostExtensionContributedRule[],
  log?: (message: string) => void,
): Promise<void> {
  const rulePath = path.join(extension.directoryPath, EXTENSION_RULE_FILE_NAME);
  try {
    const content = await readFile(rulePath, "utf8");
    if (!content.trim()) {
      log?.(
        `[extensions] skipped empty ${EXTENSION_RULE_FILE_NAME} extension=${extension.id} path=${rulePath}`,
      );
      return;
    }
    collected.push({
      id: await stablePathId(rulePath),
      extensionId: extension.id,
      extensionName: extension.manifest.displayName,
      scope: "extension",
      title: `Extension ${extension.manifest.displayName} rules`,
      path: rulePath,
      content,
    });
  } catch (error) {
    log?.(
      `[extensions] skipped unreadable ${EXTENSION_RULE_FILE_NAME} extension=${extension.id} path=${rulePath} error=${describeError(error)}`,
    );
  }
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
