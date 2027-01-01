import { execFile } from "node:child_process";
import { access } from "node:fs/promises";
import { access as checkAccess, constants } from "node:fs";
import { promisify } from "node:util";

import {
  buildWindowsCommandCandidates,
  hasWindowsExecutableExtension,
  isWindowsPlatform,
  resolveWindowsExecutableCandidate,
  splitWindowsPathEntries,
  splitWindowsPathExtEntries,
} from "@spiritagent/process/windows-path";

const execFileAsync = promisify(execFile);
const COMMAND_PATH_CACHE_TTL_MS = 30_000;
const COMMAND_PATH_CACHE_MAX_ENTRIES = 256;
const COMMAND_PATH_PROBE_BATCH_SIZE = 8;

interface CachedCommandResolution {
  command: string | null;
  expiresAt: number;
}

const commandResolutionCache = new Map<string, CachedCommandResolution>();
const inFlightCommandResolutions = new Map<string, Promise<string | null>>();
let commandResolutionCacheGeneration = 0;

export function clearLspCommandResolutionCache(): void {
  commandResolutionCacheGeneration += 1;
  commandResolutionCache.clear();
  inFlightCommandResolutions.clear();
}

function commandResolutionCacheKey(
  command: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): string {
  const pathEnv = isWindowsPlatform(platform)
    ? `${env.Path ?? env.PATH ?? ""}\0${env.PATHEXT ?? ""}`
    : (env.PATH ?? "");
  return `${platform}\0${command}\0${pathEnv}`;
}

function getCachedCommandResolution(cacheKey: string, now: number): string | null | undefined {
  const cached = commandResolutionCache.get(cacheKey);
  if (!cached) {
    return undefined;
  }
  if (cached.expiresAt <= now) {
    commandResolutionCache.delete(cacheKey);
    return undefined;
  }
  commandResolutionCache.delete(cacheKey);
  commandResolutionCache.set(cacheKey, cached);
  return cached.command;
}

function setCachedCommandResolution(cacheKey: string, command: string | null, now: number): void {
  commandResolutionCache.delete(cacheKey);
  commandResolutionCache.set(cacheKey, {
    command,
    expiresAt: now + COMMAND_PATH_CACHE_TTL_MS,
  });
  while (commandResolutionCache.size > COMMAND_PATH_CACHE_MAX_ENTRIES) {
    const oldestKey = commandResolutionCache.keys().next().value;
    if (oldestKey === undefined) {
      break;
    }
    commandResolutionCache.delete(oldestKey);
  }
}

export interface ResolvedLanguageServerCommand {
  command: string;
  args: string[];
}

/** On Windows, where/PATH often resolves to the extensionless npm Unix shim first; a spawnable target such as .cmd must be used instead. */
export async function preferWindowsSpawnableCommand(
  command: string,
  platform: NodeJS.Platform = process.platform,
): Promise<string> {
  if (!isWindowsPlatform(platform)) {
    return command;
  }
  return (
    (await resolveWindowsExecutableCandidate(command, {
      platform,
      extensions: [".cmd", ".exe", ".bat"],
    })) ?? command
  );
}

async function probeExecutableCandidate(
  candidate: string,
  platform: NodeJS.Platform,
): Promise<string | undefined> {
  try {
    const spawnable =
      isWindowsPlatform(platform) && !hasWindowsExecutableExtension(candidate)
        ? await preferWindowsSpawnableCommand(candidate, platform)
        : candidate;
    // Most candidates are absent. Resolve misses directly instead of rejecting
    // a promise for each one. Invalid paths can still throw synchronously.
    return await new Promise<string | undefined>((resolve) => {
      checkAccess(spawnable, constants.X_OK, (error) => resolve(error ? undefined : spawnable));
    });
  } catch {
    return undefined;
  }
}

async function resolveCommandPathUncached(
  command: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): Promise<string | null> {
  const candidates = buildCommandCandidates(command, env, platform);
  // All providers probe concurrently at startup. Limit each one's outstanding
  // filesystem requests and choose by PATH order, even if a later probe wins the race.
  for (let start = 0; start < candidates.length; start += COMMAND_PATH_PROBE_BATCH_SIZE) {
    const batch = candidates.slice(start, start + COMMAND_PATH_PROBE_BATCH_SIZE);
    const results = await Promise.all(
      batch.map((candidate) => probeExecutableCandidate(candidate, platform)),
    );
    for (const resolved of results) {
      if (resolved !== undefined) {
        return resolved;
      }
    }
  }
  return null;
}

export async function resolveCommandOnPath(
  command: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  args: string[] = [],
): Promise<ResolvedLanguageServerCommand | undefined> {
  const cacheKey = commandResolutionCacheKey(command, env, platform);
  const now = Date.now();
  const cached = getCachedCommandResolution(cacheKey, now);
  if (cached !== undefined) {
    return cached ? { command: cached, args: [...args] } : undefined;
  }

  let pending = inFlightCommandResolutions.get(cacheKey);
  if (!pending) {
    const generation = commandResolutionCacheGeneration;
    pending = resolveCommandPathUncached(command, env, platform).then((resolved) => {
      if (generation === commandResolutionCacheGeneration) {
        setCachedCommandResolution(cacheKey, resolved, Date.now());
      }
      return resolved;
    });
    inFlightCommandResolutions.set(cacheKey, pending);
    void pending.finally(() => {
      if (inFlightCommandResolutions.get(cacheKey) === pending) {
        inFlightCommandResolutions.delete(cacheKey);
      }
    });
  }

  const resolved = await pending;
  return resolved ? { command: resolved, args: [...args] } : undefined;
}

export function buildCommandCandidates(
  command: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): string[] {
  if (!isWindowsPlatform(platform)) {
    const seen = new Set<string>();
    const candidates: string[] = [];
    for (const rawEntry of (env.PATH ?? "").split(":")) {
      const normalized = rawEntry.trim().replace(/\/+$/, "");
      if (!normalized || seen.has(normalized)) {
        continue;
      }
      seen.add(normalized);
      candidates.push(`${normalized}/${command}`);
    }
    return candidates;
  }

  return buildWindowsCommandCandidates(
    command,
    splitWindowsPathEntries(env.Path ?? env.PATH),
    splitWindowsPathExtEntries(env.PATHEXT),
  );
}

/** Detect rustup proxy loops when the rust-analyzer component is missing. */
export function isRustAnalyzerVersionOutputHealthy(output: string): boolean {
  if (/infinite recursion detected/i.test(output)) {
    return false;
  }
  return /rust-analyzer/i.test(output);
}

async function runCommandForOutput(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
): Promise<{ stdout: string; stderr: string; code: number }> {
  try {
    const result = await execFileAsync(command, args, {
      env: { ...process.env, ...env },
      timeout: 5_000,
      windowsHide: true,
    });
    return {
      stdout: String(result.stdout ?? ""),
      stderr: String(result.stderr ?? ""),
      code: 0,
    };
  } catch (error) {
    const execError = error as NodeJS.ErrnoException & {
      stdout?: string | Buffer;
      stderr?: string | Buffer;
      code?: number | string;
    };
    return {
      stdout: String(execError.stdout ?? ""),
      stderr: String(execError.stderr ?? ""),
      code: typeof execError.code === "number" ? execError.code : 1,
    };
  }
}

async function resolveRustAnalyzerViaRustup(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): Promise<ResolvedLanguageServerCommand | undefined> {
  const rustup = await resolveCommandOnPath("rustup", env, platform, []);
  if (!rustup) {
    return undefined;
  }

  const which = await runCommandForOutput(rustup.command, ["which", "rust-analyzer"], env);
  if (which.code !== 0) {
    return undefined;
  }

  const resolvedPath = which.stdout.trim();
  if (!resolvedPath) {
    return undefined;
  }

  try {
    await access(resolvedPath, constants.X_OK);
  } catch {
    return undefined;
  }

  return { command: resolvedPath, args: [] };
}

async function isRustAnalyzerHealthy(command: string, env: NodeJS.ProcessEnv): Promise<boolean> {
  const result = await runCommandForOutput(command, ["--version"], env);
  const combined = `${result.stdout}\n${result.stderr}`.trim();
  return result.code === 0 && isRustAnalyzerVersionOutputHealthy(combined);
}

export async function resolveRustAnalyzerOnPath(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): Promise<ResolvedLanguageServerCommand | undefined> {
  const fromRustup = await resolveRustAnalyzerViaRustup(env, platform);
  if (fromRustup && (await isRustAnalyzerHealthy(fromRustup.command, env))) {
    return fromRustup;
  }

  const fromPath = await resolveCommandOnPath("rust-analyzer", env, platform, []);
  if (!fromPath) {
    return undefined;
  }

  if (!(await isRustAnalyzerHealthy(fromPath.command, env))) {
    return undefined;
  }

  return fromPath;
}

export async function resolveClangdOnPath(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): Promise<ResolvedLanguageServerCommand | undefined> {
  return resolveCommandOnPath("clangd", env, platform, ["--background-index"]);
}

export async function resolvePyrightOnPath(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): Promise<ResolvedLanguageServerCommand | undefined> {
  return resolveCommandOnPath("pyright-langserver", env, platform, ["--stdio"]);
}

export async function resolveGoplsOnPath(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): Promise<ResolvedLanguageServerCommand | undefined> {
  return resolveCommandOnPath("gopls", env, platform, []);
}
