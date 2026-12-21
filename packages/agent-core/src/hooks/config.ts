import { realpathSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";

import { isRecord } from "../json-guards.js";
import { HookConfigError } from "./errors.js";
import {
  DEFAULT_HOOK_TIMEOUT_SECONDS,
  HOOK_CONFIG_VERSION,
  HOOK_EVENT_NAMES,
  HOOKS_CONFIG_FILE_NAME,
  type HookDefinition,
  type HookEventName,
  type HooksConfigFile,
  type ResolvedHookDefinition,
} from "./types.js";

export { HOOKS_CONFIG_FILE_NAME };

export function emptyHooksConfigFile(): HooksConfigFile {
  return { version: HOOK_CONFIG_VERSION, hooks: {} };
}

function parseHookDefinition(raw: unknown, label: string): HookDefinition {
  if (!isRecord(raw)) {
    throw new HookConfigError(`${label} must be an object.`);
  }

  const command = typeof raw.command === "string" ? raw.command.trim() : "";
  if (!command) {
    throw new HookConfigError(`${label}.command is required.`);
  }

  const definition: HookDefinition = { command };

  if (raw.timeout !== undefined) {
    if (typeof raw.timeout !== "number" || !Number.isFinite(raw.timeout) || raw.timeout <= 0) {
      throw new HookConfigError(`${label}.timeout must be a positive number.`);
    }
    definition.timeout = raw.timeout;
  }

  if (raw.failClosed !== undefined) {
    if (typeof raw.failClosed !== "boolean") {
      throw new HookConfigError(`${label}.failClosed must be a boolean.`);
    }
    definition.failClosed = raw.failClosed;
  }

  if (raw.matcher !== undefined) {
    if (typeof raw.matcher !== "string" || !raw.matcher.trim()) {
      throw new HookConfigError(`${label}.matcher must be a non-empty string.`);
    }
    definition.matcher = raw.matcher.trim();
  }

  return definition;
}

export function parseHooksConfigFile(raw: unknown): HooksConfigFile {
  if (!isRecord(raw)) {
    throw new HookConfigError("hooks.json root must be an object.");
  }

  if (raw.version !== HOOK_CONFIG_VERSION) {
    throw new HookConfigError(`Unsupported hooks.json version: ${String(raw.version)}`);
  }

  if (!isRecord(raw.hooks)) {
    throw new HookConfigError('hooks.json "hooks" must be an object.');
  }

  const hooks: HooksConfigFile["hooks"] = {};
  for (const [key, value] of Object.entries(raw.hooks)) {
    if (!HOOK_EVENT_NAMES.includes(key as HookEventName)) {
      throw new HookConfigError(`Unknown hook event: ${key}`);
    }
    if (!Array.isArray(value)) {
      throw new HookConfigError(`hooks.${key} must be an array.`);
    }
    hooks[key as HookEventName] = value.map((entry, index) =>
      parseHookDefinition(entry, `hooks.${key}[${index}]`),
    );
  }

  return { version: HOOK_CONFIG_VERSION, hooks };
}

const MAX_COMPILED_HOOK_MATCHERS = 512;
const compiledHookMatcherCache = new Map<string, RegExp>();

function compileHookMatcher(pattern: string): RegExp | undefined {
  const cached = compiledHookMatcherCache.get(pattern);
  if (cached !== undefined) {
    return cached;
  }

  let regex: RegExp;
  try {
    regex = new RegExp(pattern);
  } catch {
    return undefined;
  }

  if (compiledHookMatcherCache.size >= MAX_COMPILED_HOOK_MATCHERS) {
    compiledHookMatcherCache.clear();
  }
  compiledHookMatcherCache.set(pattern, regex);
  return regex;
}

export function resolveMergedHookDefinitions(
  user: HooksConfigFile,
  workspace: HooksConfigFile,
  event: HookEventName,
  userConfigDir: string,
  workspaceConfigDir?: string,
  matcherTarget?: string,
): ResolvedHookDefinition[] {
  const userEntries = user.hooks[event];
  const workspaceEntries = workspaceConfigDir ? workspace.hooks[event] : undefined;
  if (
    (!userEntries || userEntries.length === 0) &&
    (!workspaceEntries || workspaceEntries.length === 0)
  ) {
    return [];
  }

  const resolved: ResolvedHookDefinition[] = [];

  const append = (entries: HookDefinition[], scope: "user" | "workspace", configDir: string) => {
    for (const entry of entries) {
      if (entry.matcher && matcherTarget !== undefined) {
        const regex = compileHookMatcher(entry.matcher);
        if (!regex) {
          console.warn(
            `Ignoring invalid hook matcher for ${event} in ${scope} config: ${entry.matcher}`,
          );
          continue;
        }
        if (!regex.test(matcherTarget)) {
          continue;
        }
      }
      resolved.push({
        ...entry,
        scope,
        configDir,
        timeout:
          entry.timeout !== undefined && entry.timeout > 0
            ? entry.timeout
            : DEFAULT_HOOK_TIMEOUT_SECONDS,
      });
    }
  };

  if (userEntries && userEntries.length > 0) {
    append(userEntries, "user", userConfigDir);
  }
  if (workspaceConfigDir && workspaceEntries && workspaceEntries.length > 0) {
    append(workspaceEntries, "workspace", workspaceConfigDir);
  }

  return resolved;
}

export function resolveHookCommandPath(definition: ResolvedHookDefinition): string {
  const command = definition.command.trim();
  if (command.startsWith("/") || /^[A-Za-z]:\\/.test(command)) {
    return command;
  }

  const configRoot = resolve(definition.configDir);
  const resolved = resolve(configRoot, command);
  const relativePath = relative(configRoot, resolved);
  if (relativePath.startsWith("..") || isAbsolute(relativePath)) {
    throw new HookConfigError(`Hook command escapes config directory: ${command}`);
  }

  try {
    const realConfigRoot = realpathSync.native(configRoot);
    const realResolved = realpathSync.native(resolved);
    const relativeReal = relative(realConfigRoot, realResolved);
    if (relativeReal.startsWith("..") || isAbsolute(relativeReal)) {
      throw new HookConfigError(`Hook command escapes config directory via symlink: ${command}`);
    }
    return realResolved;
  } catch (error) {
    if (error instanceof HookConfigError) {
      throw error;
    }
    return resolved;
  }
}
