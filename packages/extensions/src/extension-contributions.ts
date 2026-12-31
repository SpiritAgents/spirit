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
  /** Model operations are bound to the winning in-process server, never to a tool name alone. */
  modelTools?: Record<
    string,
    {
      artifact: "image" | "video";
      referenceImagesArgument?: string;
      headlines: import("@spiritagent/provider").LocalizedToolCardHeadlines;
    }
  >;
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

interface PreparedMcpServerCandidate {
  extension: HostInstalledExtension;
  name: string;
  server: McpServerConfig;
}

interface ExtensionRawContributionResult {
  extension: HostInstalledExtension;
  mcpCandidates: PreparedMcpServerCandidate[];
  mcpLogs: string[];
  hooks: HostExtensionContributedHook[];
  hooksLogs: string[];
  skills: HostExtensionContributedSkill[];
  skillsLogs: string[];
  rule?: HostExtensionContributedRule;
  rulesLogs: string[];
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

  // Stage 1: read and parse all extension files in parallel across extensions and contribution kinds.
  const rawResults = await Promise.all(
    ordered.map(async (extension): Promise<ExtensionRawContributionResult> => {
      const [mcpResult, hooksResult, skillsResult, rulesResult] = await Promise.all([
        isDeclaredInstructionContribution(extension, "mcp")
          ? readExtensionMcpContribution(extension, options)
          : Promise.resolve({ candidates: [], logs: [] }),
        isDeclaredInstructionContribution(extension, "hooks")
          ? readExtensionHooksContribution(extension)
          : Promise.resolve({ hooks: [], logs: [] }),
        isDeclaredInstructionContribution(extension, "skills")
          ? readExtensionSkillsContribution(extension)
          : Promise.resolve({ skills: [], logs: [] }),
        isDeclaredInstructionContribution(extension, "rules")
          ? readExtensionRulesContribution(extension)
          : Promise.resolve({ rule: undefined, logs: [] }),
      ]);
      return {
        extension,
        mcpCandidates: mcpResult.candidates,
        mcpLogs: mcpResult.logs,
        hooks: hooksResult.hooks,
        hooksLogs: hooksResult.logs,
        skills: skillsResult.skills,
        skillsLogs: skillsResult.logs,
        ...(rulesResult.rule ? { rule: rulesResult.rule } : {}),
        rulesLogs: rulesResult.logs,
      };
    }),
  );

  // Stage 2: group MCP candidates by server name in deterministic `ordered` order so
  // non-colliding servers resolve secrets in parallel while collisions preserve exact shadowing.
  const mcpCandidatesByName = new Map<string, PreparedMcpServerCandidate[]>();
  for (const result of rawResults) {
    for (const candidate of result.mcpCandidates) {
      let bucket = mcpCandidatesByName.get(candidate.name);
      if (!bucket) {
        bucket = [];
        mcpCandidatesByName.set(candidate.name, bucket);
      }
      bucket.push(candidate);
    }
  }

  interface ResolvedMcpNameOutcome {
    winner?: {
      extensionId: string;
      server: McpServerConfig;
      ownership: HostExtensionMcpServerOwnership;
    };
    logsByExtensionId: Map<string, string[]>;
  }

  const resolvedMcpByName = new Map<string, ResolvedMcpNameOutcome>();
  await Promise.all(
    Array.from(mcpCandidatesByName.entries()).map(async ([name, candidates]) => {
      const logsByExtensionId = new Map<string, string[]>();
      const pushLog = (extensionId: string, message: string) => {
        let entries = logsByExtensionId.get(extensionId);
        if (!entries) {
          entries = [];
          logsByExtensionId.set(extensionId, entries);
        }
        entries.push(message);
      };
      let winner: ResolvedMcpNameOutcome["winner"];
      for (const candidate of candidates) {
        if (winner) {
          pushLog(
            candidate.extension.id,
            `[extensions] shadowed mcp server name=${name} kept=existing ignored=${candidate.extension.id}`,
          );
          continue;
        }
        try {
          const rewritten = rewriteExtensionMcpServer(
            candidate.server,
            candidate.extension.directoryPath,
            {
              extensionId: candidate.extension.id,
              server: name,
            },
          );
          const resolvedServer = await resolveExtensionMcpServerSecrets(
            rewritten,
            candidate.extension,
            options.loadSecret,
          );
          const sessionContext =
            candidate.server.transport.type === "extension" &&
            candidate.extension.manifest.requestedCapabilities?.includes("sessions") === true;
          const operations = candidate.extension.manifest.contributes?.modelCapabilities?.filter(
            ({ tool }) => tool.server === name,
          );
          const modelTools =
            operations?.length && sessionContext
              ? Object.fromEntries(
                  operations.map(({ tool, output, headlines, referenceImages }) => [
                    tool.name,
                    {
                      artifact: output,
                      headlines,
                      ...(referenceImages
                        ? { referenceImagesArgument: referenceImages.argument }
                        : {}),
                    },
                  ]),
                )
              : undefined;
          winner = {
            extensionId: candidate.extension.id,
            server: resolvedServer,
            ownership: {
              extensionId: candidate.extension.id,
              viewIds: (candidate.extension.manifest.contributes?.ui?.views ?? []).map(
                (view) => view.id,
              ),
              ...(sessionContext ? { sessionContext: true } : {}),
              ...(modelTools ? { modelTools } : {}),
            },
          };
        } catch (error) {
          pushLog(
            candidate.extension.id,
            `[extensions] skipped mcp server name=${name} extension=${candidate.extension.id} error=${describeError(error)}`,
          );
        }
      }
      resolvedMcpByName.set(name, { ...(winner ? { winner } : {}), logsByExtensionId });
    }),
  );

  // Stage 3: merge in exact deterministic `ordered` order (preserving insertion order and logs).
  for (const result of rawResults) {
    for (const message of result.mcpLogs) {
      log?.(message);
    }
    for (const candidate of result.mcpCandidates) {
      const outcome = resolvedMcpByName.get(candidate.name);
      if (!outcome) {
        continue;
      }
      const logsForCandidate = outcome.logsByExtensionId.get(result.extension.id);
      if (logsForCandidate) {
        for (const message of logsForCandidate) {
          log?.(message);
        }
        outcome.logsByExtensionId.delete(result.extension.id);
      }
      if (outcome.winner && outcome.winner.extensionId === result.extension.id) {
        mcp.servers[candidate.name] = outcome.winner.server;
        mcpOwnership[candidate.name] = outcome.winner.ownership;
      }
    }

    for (const message of result.hooksLogs) {
      log?.(message);
    }
    hooks.push(...result.hooks);

    for (const message of result.skillsLogs) {
      log?.(message);
    }
    for (const skill of result.skills) {
      if (skillNames.has(skill.name)) {
        log?.(`[extensions] shadowed skill name=${skill.name} kept=existing ignored=${skill.path}`);
        continue;
      }
      skillNames.add(skill.name);
      skills.push(skill);
    }

    for (const message of result.rulesLogs) {
      log?.(message);
    }
    if (result.rule) {
      rules.push(result.rule);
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

/** Show contribution summaries even when the extension is disabled. */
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

async function readExtensionMcpContribution(
  extension: HostInstalledExtension,
  options: HostExtensionInstructionContributionOptions = {},
): Promise<{ candidates: PreparedMcpServerCandidate[]; logs: string[] }> {
  const configPath = path.join(extension.directoryPath, EXTENSION_MCP_CONFIG_FILE_NAME);
  let parsed: McpConfigFile;
  try {
    const raw = await readFile(configPath, "utf8");
    parsed = parseMcpConfigFile(JSON.parse(raw) as unknown);
  } catch (error) {
    return {
      candidates: [],
      logs: [
        `[extensions] skipped invalid ${EXTENSION_MCP_CONFIG_FILE_NAME} extension=${extension.id} path=${configPath} error=${describeError(error)}`,
      ],
    };
  }

  const declaredByName = new Map(
    (extension.manifest.contributes?.mcp ?? []).map((entry) => [entry.name, entry] as const),
  );

  const candidates: PreparedMcpServerCandidate[] = [];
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
    candidates.push({ extension, name, server });
  }
  return { candidates, logs: [] };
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
  const entries = Object.entries(server.transport.headers);
  // Validate all declared slots upfront before firing parallel secret loads.
  const prepared = entries.map(([name, template]) => {
    const references = findExtensionMcpSecretReferences(template);
    assertExtensionMcpSecretSlotsDeclared(template, declaredSlots);
    if (references.length > 0 && !loadSecret) {
      if (references.every((reference) => reference.optional)) {
        return { name, template, skip: true as const };
      }
      throw new Error("Extension secret storage is unavailable for MCP contributions.");
    }
    return { name, template, skip: false as const };
  });

  const resolvedEntries = await Promise.all(
    prepared.map(async (item) => {
      if (item.skip) {
        return undefined;
      }
      const resolved = await resolveExtensionMcpSecretTemplate(item.template, async (slot) =>
        loadSecret ? loadSecret(extension.id, slot) : undefined,
      );
      return resolved !== undefined ? ([item.name, resolved] as const) : undefined;
    }),
  );

  const headers: Record<string, string> = {};
  for (const entry of resolvedEntries) {
    if (entry) {
      headers[entry[0]] = entry[1];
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

async function readExtensionHooksContribution(
  extension: HostInstalledExtension,
): Promise<{ hooks: HostExtensionContributedHook[]; logs: string[] }> {
  const configPath = path.join(extension.directoryPath, EXTENSION_HOOKS_CONFIG_FILE_NAME);
  try {
    const raw = await readFile(configPath, "utf8");
    const parsed = parseHooksConfigFile(JSON.parse(raw) as unknown);
    const configDir = path.resolve(extension.directoryPath);
    const collected: HostExtensionContributedHook[] = [];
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
    return { hooks: collected, logs: [] };
  } catch (error) {
    return {
      hooks: [],
      logs: [
        `[extensions] skipped invalid ${EXTENSION_HOOKS_CONFIG_FILE_NAME} extension=${extension.id} path=${configPath} error=${describeError(error)}`,
      ],
    };
  }
}

async function readExtensionSkillsContribution(
  extension: HostInstalledExtension,
): Promise<{ skills: HostExtensionContributedSkill[]; logs: string[] }> {
  const skillsRoot = path.join(extension.directoryPath, EXTENSION_SKILLS_DIR_NAME);
  let directoryEntries;
  try {
    directoryEntries = await readdir(skillsRoot, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return {
        skills: [],
        logs: [
          `[extensions] skipped missing ${EXTENSION_SKILLS_DIR_NAME} directory extension=${extension.id}`,
        ],
      };
    }
    return {
      skills: [],
      logs: [
        `[extensions] skipped unreadable ${EXTENSION_SKILLS_DIR_NAME} directory extension=${extension.id} error=${describeError(error)}`,
      ],
    };
  }

  const skillDirs = directoryEntries
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(skillsRoot, entry.name))
    .sort((left, right) => left.localeCompare(right));

  const parsedSkills = await Promise.all(
    skillDirs.map(async (skillDir) => {
      const skillPath = path.join(skillDir, SKILL_FILE_NAME);
      const localLogs: string[] = [];
      const parsed = await parseExtensionSkillDocument(skillPath, path.basename(skillDir), (msg) =>
        localLogs.push(msg),
      );
      if (!parsed) {
        return { skill: undefined, logs: localLogs };
      }
      const id = await stablePathId(skillPath);
      return {
        skill: {
          id,
          extensionId: extension.id,
          extensionName: extension.manifest.displayName,
          scope: "extension" as const,
          name: parsed.name,
          description: parsed.description,
          path: skillPath,
          content: parsed.body,
        },
        logs: localLogs,
      };
    }),
  );

  const skills: HostExtensionContributedSkill[] = [];
  const logs: string[] = [];
  for (const item of parsedSkills) {
    logs.push(...item.logs);
    if (item.skill) {
      skills.push(item.skill);
    }
  }
  return { skills, logs };
}

async function parseExtensionSkillDocument(
  filePath: string,
  directoryName: string,
  log?: (message: string) => void,
): Promise<{ name: string; description: string; body: string } | undefined> {
  let raw: string;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }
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

async function readExtensionRulesContribution(
  extension: HostInstalledExtension,
): Promise<{ rule?: HostExtensionContributedRule; logs: string[] }> {
  const rulePath = path.join(extension.directoryPath, EXTENSION_RULE_FILE_NAME);
  try {
    const content = await readFile(rulePath, "utf8");
    if (!content.trim()) {
      return {
        logs: [
          `[extensions] skipped empty ${EXTENSION_RULE_FILE_NAME} extension=${extension.id} path=${rulePath}`,
        ],
      };
    }
    return {
      rule: {
        id: await stablePathId(rulePath),
        extensionId: extension.id,
        extensionName: extension.manifest.displayName,
        scope: "extension",
        title: `Extension ${extension.manifest.displayName} rules`,
        path: rulePath,
        content,
      },
      logs: [],
    };
  } catch (error) {
    return {
      logs: [
        `[extensions] skipped unreadable ${EXTENSION_RULE_FILE_NAME} extension=${extension.id} path=${rulePath} error=${describeError(error)}`,
      ],
    };
  }
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
