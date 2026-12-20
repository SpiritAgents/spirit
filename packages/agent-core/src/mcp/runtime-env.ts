import { execFile } from "node:child_process";
import { access } from "node:fs/promises";
import { isAbsolute, join } from "node:path";

import { normalizeMcpServerConfig, resolveEnvRecord } from "./config.js";
import { McpConfigError } from "./errors.js";
import { NOOP_MCP_LOGGER, type ResolvedMcpLogger } from "./logger.js";
import type {
  McpServerConfig,
  ResolvedMcpServerConfig,
  ResolvedMcpTransportConfig,
} from "./types.js";
import {
  buildWindowsCommandCandidates,
  isWindowsPlatform,
  splitWindowsPathEntries,
  splitWindowsPathExtEntries,
} from "./windows.js";

const WINDOWS_USER_ENV_REGISTRY_PATH = "HKCU\\Environment";
const WINDOWS_MACHINE_ENV_REGISTRY_PATH =
  "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment";

export type EnvLookupStore = Map<string, string>;

export interface EnvSnapshot {
  lookup: EnvLookupStore;
  inheritedEnv: Readonly<Record<string, string>>;
  version: number;
}

const cachedInheritedEnvByLookup = new WeakMap<EnvLookupStore, Readonly<Record<string, string>>>();

/** Builds process + persisted Windows environment lookup tables with per-instance snapshot caching. */
export class McpEnvResolver {
  private windowsEnvLookupPromise: Promise<EnvLookupStore> | undefined;
  private cachedSnapshot:
    | {
        processEnv: Map<string, string>;
        lookup: EnvLookupStore;
        inheritedEnv: Record<string, string>;
        version: number;
      }
    | undefined;
  private nextVersion = 1;

  async getEnvSnapshot(): Promise<EnvSnapshot> {
    if (this.cachedSnapshot && this.processEnvMatches(this.cachedSnapshot.processEnv)) {
      return {
        lookup: this.cachedSnapshot.lookup,
        inheritedEnv: this.cachedSnapshot.inheritedEnv,
        version: this.cachedSnapshot.version,
      };
    }

    const processEnv = new Map<string, string>();
    const lookup = new Map<string, string>();
    const inheritedEnv: Record<string, string> = {};
    const processKeys = new Set<string>();

    for (const key in process.env) {
      const value = process.env[key];
      if (typeof value !== "string") {
        continue;
      }

      processEnv.set(key, value);
      inheritedEnv[key] = value;
      const normalized = normalizeEnvKey(key);
      processKeys.add(normalized);
      lookup.set(normalized, value);
    }

    if (isWindowsPlatform()) {
      const persisted = await this.loadWindowsEnvLookupStore();
      for (const [key, value] of persisted) {
        if (processKeys.has(key)) {
          continue;
        }

        lookup.set(key, value);
        inheritedEnv[key] = value;
      }
    }

    const version = this.nextVersion;
    this.nextVersion += 1;
    cachedInheritedEnvByLookup.set(lookup, inheritedEnv);
    this.cachedSnapshot = { processEnv, lookup, inheritedEnv, version };
    return { lookup, inheritedEnv, version };
  }

  async buildEnvLookupStore(): Promise<EnvLookupStore> {
    return (await this.getEnvSnapshot()).lookup;
  }

  private processEnvMatches(previous: Map<string, string>): boolean {
    let count = 0;
    for (const key in process.env) {
      const value = process.env[key];
      if (typeof value !== "string") {
        continue;
      }
      if (previous.get(key) !== value) {
        return false;
      }
      count += 1;
    }
    return count === previous.size;
  }

  private async loadWindowsEnvLookupStore(): Promise<EnvLookupStore> {
    if (this.windowsEnvLookupPromise) {
      return this.windowsEnvLookupPromise;
    }

    this.windowsEnvLookupPromise = (async () => {
      const lookup = new Map<string, string>();
      const machine = await queryWindowsRegistryEnvironment(WINDOWS_MACHINE_ENV_REGISTRY_PATH);
      const user = await queryWindowsRegistryEnvironment(WINDOWS_USER_ENV_REGISTRY_PATH);

      for (const [key, value] of Object.entries(machine)) {
        lookup.set(normalizeEnvKey(key), value);
      }
      for (const [key, value] of Object.entries(user)) {
        lookup.set(normalizeEnvKey(key), value);
      }

      return lookup;
    })();

    return this.windowsEnvLookupPromise;
  }
}

export async function resolveRuntimeServerConfig(
  name: string,
  server: McpServerConfig,
  workspaceRoot: string,
  lookup: EnvLookupStore,
  logger: ResolvedMcpLogger = NOOP_MCP_LOGGER,
): Promise<ResolvedMcpServerConfig> {
  const normalized = normalizeMcpServerConfig(name, server);

  return {
    ...normalized,
    transport: await resolveRuntimeTransportConfig(
      normalized.transport,
      workspaceRoot,
      lookup,
      logger,
    ),
  };
}

export async function resolveRuntimeTransportConfig(
  transport: ResolvedMcpTransportConfig,
  workspaceRoot: string,
  lookup: EnvLookupStore,
  logger: ResolvedMcpLogger = NOOP_MCP_LOGGER,
): Promise<ResolvedMcpTransportConfig> {
  switch (transport.type) {
    case "stdio": {
      const inheritedEnv =
        cachedInheritedEnvByLookup.get(lookup) ?? inheritedProcessEnvironment(lookup);
      const resolvedOverrides = resolveEnvRecord(transport.env, (name) =>
        lookupEnvValue(lookup, name),
      );
      const env = {
        ...inheritedEnv,
        ...resolvedOverrides,
      };

      const requestedCwd =
        transport.cwd === undefined ? undefined : resolveStdioCwd(workspaceRoot, transport.cwd);
      const cwd = await firstExistingDirectory([requestedCwd, workspaceRoot]);
      const args = await resolveStdioArgsAgainstCwd(transport.args, requestedCwd ?? cwd);
      if (requestedCwd && requestedCwd !== cwd) {
        logger.warn("[mcp-service] stdio.cwd.missing", {
          requested: requestedCwd,
          used: cwd,
        });
      }

      return {
        ...transport,
        command: await resolveStdioCommand(transport.command, env),
        env,
        args,
        ...(cwd === undefined ? {} : { cwd }),
      };
    }
    case "http":
      return {
        ...transport,
        headers: resolveEnvRecord(transport.headers, (name) => lookupEnvValue(lookup, name)),
      };
    case "extension":
      return transport;
  }
}

export async function resolveStdioCommand(
  command: string,
  env: Record<string, string>,
): Promise<string> {
  const trimmed = command.trim();
  const hasDirectorySeparator = trimmed.includes("\\") || trimmed.includes("/");
  if (isAbsolute(trimmed) || hasDirectorySeparator) {
    const resolved = await resolveCommandCandidate(trimmed);
    if (!resolved) {
      throw new McpConfigError(`MCP executable not found: ${trimmed}`);
    }

    return resolved;
  }

  if (!isWindowsPlatform()) {
    return trimmed;
  }

  const pathEntries = splitWindowsPathEntries(env.PATH ?? process.env.PATH);
  const pathExtEntries = splitWindowsPathExtEntries(env.PATHEXT ?? process.env.PATHEXT);
  for (const candidate of buildWindowsCommandCandidates(trimmed, pathEntries, pathExtEntries)) {
    if (await pathExists(candidate)) {
      return candidate;
    }
  }

  return trimmed;
}

export function resolveStdioCwd(workspaceRoot: string, cwd: string): string {
  return isAbsolute(cwd) ? cwd : join(workspaceRoot, cwd);
}

export async function resolveStdioArgsAgainstCwd(
  args: string[],
  cwd: string | undefined,
): Promise<string[]> {
  if (!cwd || args.length === 0) {
    return args;
  }

  return Promise.all(
    args.map(async (arg) => {
      if (!arg || arg.startsWith("-") || isAbsolute(arg)) {
        return arg;
      }
      const candidate = join(cwd, arg);
      return (await pathExists(candidate)) ? candidate : arg;
    }),
  );
}

export function inheritedProcessEnvironment(lookup: EnvLookupStore): Record<string, string> {
  const env: Record<string, string> = {};
  const processKeys = new Set<string>();

  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value !== "string") {
      continue;
    }

    env[key] = value;
    processKeys.add(normalizeEnvKey(key));
  }

  for (const [key, value] of lookup) {
    if (processKeys.has(key)) {
      continue;
    }

    env[key] = value;
  }

  return env;
}

export function parseWindowsRegistryEnvironment(output: string): Record<string, string> {
  const values: Record<string, string> = {};

  for (const line of output.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("HKEY_")) {
      continue;
    }

    const parts = trimmed.split(/\s{2,}/u);
    if (parts.length < 3) {
      continue;
    }

    const [name, type, ...valueParts] = parts;
    if (name === undefined || type === undefined || !type.startsWith("REG_")) {
      continue;
    }

    values[name] = valueParts.join("  ").trim();
  }

  return values;
}

async function resolveCommandCandidate(path: string): Promise<string | undefined> {
  if (isWindowsPlatform() && !/\.[^\\/.]+$/u.test(path)) {
    const extensions = splitWindowsPathExtEntries(process.env.PATHEXT);
    for (const extension of extensions) {
      const candidate = `${path}${extension}`;
      if (await pathExists(candidate)) {
        return candidate;
      }
    }
  }

  return (await pathExists(path)) ? path : undefined;
}

async function firstExistingDirectory(
  candidates: Array<string | undefined>,
): Promise<string | undefined> {
  for (const candidate of candidates) {
    if (!candidate) {
      continue;
    }
    if (await pathExists(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

function lookupEnvValue(lookup: EnvLookupStore, name: string): string | undefined {
  return lookup.get(normalizeEnvKey(name));
}

function normalizeEnvKey(name: string): string {
  return isWindowsPlatform() ? name.toUpperCase() : name;
}

async function queryWindowsRegistryEnvironment(path: string): Promise<Record<string, string>> {
  if (!isWindowsPlatform()) {
    return {};
  }

  const output = await execRegistryQuery(path);
  return parseWindowsRegistryEnvironment(output);
}

function execRegistryQuery(path: string): Promise<string> {
  return new Promise((resolve) => {
    execFile(
      "reg",
      ["query", path],
      {
        encoding: "utf8",
        windowsHide: true,
        maxBuffer: 1024 * 1024,
      },
      (error, stdout) => {
        if (error) {
          resolve("");
          return;
        }

        resolve(String(stdout));
      },
    );
  });
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
