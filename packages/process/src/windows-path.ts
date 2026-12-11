import { constants } from "node:fs";
import { access } from "node:fs/promises";

export const DEFAULT_WINDOWS_PATHEXT: readonly string[] = [".com", ".exe", ".cmd", ".bat"];

export function isWindowsPlatform(platform: NodeJS.Platform = process.platform): boolean {
  return platform === "win32";
}

export function hasWindowsExecutableExtension(commandPath: string): boolean {
  return /\.[^\\/.]+$/u.test(commandPath);
}

export function splitWindowsPathEntries(value: string | undefined): string[] {
  if (!value) {
    return [];
  }

  return value
    .split(";")
    .map((entry) =>
      entry
        .trim()
        .replace(/^"(.*)"$/u, "$1")
        .trim(),
    )
    .filter((entry) => entry.length > 0);
}

export function splitWindowsPathExtEntries(value: string | undefined): string[] {
  const source = value ?? DEFAULT_WINDOWS_PATHEXT.join(";");
  const entries = source
    .split(";")
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.length > 0);

  return dedupePreservingOrder(entries);
}

export function buildWindowsCommandCandidates(
  command: string,
  pathEntries: readonly string[],
  pathExtEntries: readonly string[],
): string[] {
  const trimmedCommand = command.trim();
  if (!trimmedCommand) {
    return [];
  }

  const hasDirectorySeparator = trimmedCommand.includes("\\") || trimmedCommand.includes("/");
  const hasExtension = hasWindowsExecutableExtension(trimmedCommand);
  const basePaths = hasDirectorySeparator
    ? [trimmedCommand]
    : pathEntries.map((entry) => `${entry.replace(/[\\/]+$/u, "")}\\${trimmedCommand}`);
  const extensions = hasExtension
    ? [""]
    : pathExtEntries.length > 0
      ? pathExtEntries
      : DEFAULT_WINDOWS_PATHEXT;

  const candidates: string[] = [];
  for (const basePath of basePaths) {
    for (const extension of extensions) {
      candidates.push(extension ? `${basePath}${extension}` : basePath);
    }
  }

  return dedupePreservingOrder(candidates);
}

export interface ResolveWindowsExecutableOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  /** Override the extension search list (defaults to `PATHEXT` entries). */
  extensions?: readonly string[];
  exists?: (candidate: string) => Promise<boolean>;
}

async function defaultPathExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolves a concrete command path to an existing spawnable executable,
 * expanding Windows executable extensions when `commandPath` has no extension.
 */
export async function resolveWindowsExecutableCandidate(
  commandPath: string,
  options: ResolveWindowsExecutableOptions = {},
): Promise<string | undefined> {
  const platform = options.platform ?? process.platform;
  const exists = options.exists ?? defaultPathExists;

  if (isWindowsPlatform(platform) && !hasWindowsExecutableExtension(commandPath)) {
    const extensions =
      options.extensions ?? splitWindowsPathExtEntries((options.env ?? process.env).PATHEXT);
    for (const extension of extensions) {
      const candidate = `${commandPath}${extension}`;
      if (await exists(candidate)) {
        return candidate;
      }
    }
  }

  return (await exists(commandPath)) ? commandPath : undefined;
}

/**
 * Resolves a Windows command name or path using `PATH` and `PATHEXT`,
 * returning the first existing candidate or `undefined`.
 */
export async function resolveWindowsCommandOnPath(
  command: string,
  options: ResolveWindowsExecutableOptions = {},
): Promise<string | undefined> {
  const platform = options.platform ?? process.platform;
  if (!isWindowsPlatform(platform)) {
    return undefined;
  }

  const env = options.env ?? process.env;
  const exists = options.exists ?? defaultPathExists;
  const pathEntries = splitWindowsPathEntries(env.Path ?? env.PATH);
  const pathExtEntries = options.extensions ?? splitWindowsPathExtEntries(env.PATHEXT);

  for (const candidate of buildWindowsCommandCandidates(command, pathEntries, pathExtEntries)) {
    if (await exists(candidate)) {
      return candidate;
    }
  }

  return undefined;
}

function dedupePreservingOrder(entries: readonly string[]): string[] {
  const seen = new Set<string>();
  const unique: string[] = [];

  for (const entry of entries) {
    if (seen.has(entry)) {
      continue;
    }

    seen.add(entry);
    unique.push(entry);
  }

  return unique;
}
