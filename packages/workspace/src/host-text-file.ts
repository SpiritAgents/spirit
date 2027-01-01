import { Buffer } from "node:buffer";
import { readFile, realpath, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

import i18n from "@spiritagent/i18n/host";
import type { HostTextFileStatResult, WorkspaceReadTextFileResult } from "@spiritagent/api/types";

import {
  WORKSPACE_IMAGE_FILE_MAX_BYTES,
  WORKSPACE_TEXT_FILE_MAX_BYTES,
  workspaceTextFileResultFromBuffer,
} from "./workspace-files.js";
import { hasSupportedImageExtension } from "./image-file-support.js";

export type HostTextFileAccessMode = "read" | "write";

export interface HostTextFileAccessOptions {
  /** Directory roots allowed for host file access (e.g. active/recent workspaces and worktrees). */
  allowedRoots: readonly string[];
  /**
   * Spirit data directory whose safe content subdirectories are allowed while sensitive runtime
   * files (tokens, config, trust store, database, host blobs) remain blocked.
   */
  spiritDataDir?: string;
  /** Optional home directory override for sensitive-path protection (defaults to os.homedir()). */
  homeDir?: string;
}

export class HostTextFileAccessDeniedError extends Error {
  readonly code = "HOST_FILE_ACCESS_DENIED";
  readonly statusCode = 403;

  constructor(message = "Access to host path is not permitted.") {
    super(message);
    this.name = "HostTextFileAccessDeniedError";
  }
}

const READABLE_SPIRIT_DATA_SUBDIRS = [
  "rules",
  "skills",
  "dreams",
  "hooks",
  "sessions",
  "web-view-downloads",
] as const;

const WRITABLE_SPIRIT_DATA_SUBDIRS = ["rules", "skills", "dreams", "hooks"] as const;

const SENSITIVE_SPIRIT_DATA_ENTRIES = [
  "server",
  "blobs",
  "server.token",
  "config.json",
  "workspace-capability-trust.json",
  "sessions.db",
  "sessions.db-wal",
  "sessions.db-shm",
] as const;

const SENSITIVE_HOME_ENTRIES = [
  ".ssh",
  ".gnupg",
  ".aws",
  ".kube",
  ".docker",
  ".npmrc",
  ".netrc",
  ".git-credentials",
  path.join(".config", "gh"),
  ".password-store",
] as const;

function normalizeForComparison(filePath: string): string {
  const resolved = path.resolve(filePath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function isNormalizedPathInsideOrEqual(normalizedRoot: string, normalizedTarget: string): boolean {
  const relative = path.relative(normalizedRoot, normalizedTarget);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

interface CanonicalizeTargetResult {
  canonicalPath: string;
  exists: boolean;
  enoentError?: unknown;
}

async function canonicalizeExistingOrNearestAncestorWithStatus(
  targetPath: string,
): Promise<CanonicalizeTargetResult> {
  const resolved = path.resolve(targetPath);
  let enoentError: unknown;
  try {
    return {
      canonicalPath: await realpath(resolved),
      exists: true,
    };
  } catch (error) {
    if (
      typeof error !== "object" ||
      error === null ||
      !("code" in error) ||
      (error as NodeJS.ErrnoException).code !== "ENOENT"
    ) {
      throw error;
    }
    enoentError = error;
  }

  const trailingSegments: string[] = [];
  let current = resolved;
  while (true) {
    const parent = path.dirname(current);
    if (parent === current) {
      return { canonicalPath: resolved, exists: false, enoentError };
    }
    trailingSegments.unshift(path.basename(current));
    current = parent;
    try {
      const canonicalAncestor = await realpath(current);
      return {
        canonicalPath: path.join(canonicalAncestor, ...trailingSegments),
        exists: false,
        enoentError,
      };
    } catch (error) {
      if (
        typeof error !== "object" ||
        error === null ||
        !("code" in error) ||
        (error as NodeJS.ErrnoException).code !== "ENOENT"
      ) {
        return { canonicalPath: resolved, exists: false, enoentError };
      }
    }
  }
}

async function canonicalizeRoot(rootPath: string): Promise<string | undefined> {
  try {
    const { canonicalPath } = await canonicalizeExistingOrNearestAncestorWithStatus(
      path.resolve(rootPath),
    );
    return canonicalPath;
  } catch {
    return undefined;
  }
}

async function isInAllowedRoot(
  normalizedTarget: string,
  options: HostTextFileAccessOptions,
  mode: HostTextFileAccessMode,
): Promise<boolean> {
  const candidates = new Set<string>();
  for (const root of options.allowedRoots) {
    const trimmed = root.trim();
    if (trimmed) {
      candidates.add(path.resolve(trimmed));
    }
  }
  const spiritDataDir = options.spiritDataDir?.trim();
  if (spiritDataDir) {
    const subdirs = mode === "write" ? WRITABLE_SPIRIT_DATA_SUBDIRS : READABLE_SPIRIT_DATA_SUBDIRS;
    for (const subdir of subdirs) {
      candidates.add(path.resolve(path.join(spiritDataDir, subdir)));
    }
  }

  const containsTarget = (root: string | undefined): boolean =>
    !!root && isNormalizedPathInsideOrEqual(normalizeForComparison(root), normalizedTarget);

  // A prefix only prioritizes a candidate. Authorize against canonical
  // paths, including aliases that may point into a different directory.
  for (const candidate of candidates) {
    const prefix = process.platform === "win32" ? candidate.toLowerCase() : candidate;
    if (normalizedTarget.startsWith(prefix)) {
      if (containsTarget(await canonicalizeRoot(candidate))) return true;
      candidates.delete(candidate);
      break;
    }
  }
  return (await Promise.all(Array.from(candidates, canonicalizeRoot))).some(containsTarget);
}

async function isSensitiveHostPath(
  normalizedTarget: string,
  options: HostTextFileAccessOptions,
): Promise<boolean> {
  const spiritDataDir = options.spiritDataDir?.trim();
  const home = options.homeDir?.trim() || homedir();

  const [canonicalDataDir, canonicalHome] = await Promise.all([
    spiritDataDir
      ? canonicalizeRoot(spiritDataDir).then((value) => value ?? path.resolve(spiritDataDir))
      : Promise.resolve(undefined),
    home
      ? canonicalizeRoot(home).then((value) => value ?? path.resolve(home))
      : Promise.resolve(undefined),
  ]);

  if (canonicalDataDir) {
    for (const entry of SENSITIVE_SPIRIT_DATA_ENTRIES) {
      if (
        isNormalizedPathInsideOrEqual(
          normalizeForComparison(path.join(canonicalDataDir, entry)),
          normalizedTarget,
        )
      ) {
        return true;
      }
    }
  }

  if (canonicalHome) {
    for (const entry of SENSITIVE_HOME_ENTRIES) {
      if (
        isNormalizedPathInsideOrEqual(
          normalizeForComparison(path.join(canonicalHome, entry)),
          normalizedTarget,
        )
      ) {
        return true;
      }
    }
  }

  return false;
}

async function assertAllowedHostFilePathWithStatus(
  absolutePath: string,
  options: HostTextFileAccessOptions,
  mode: HostTextFileAccessMode = "read",
): Promise<CanonicalizeTargetResult> {
  const cleaned = absolutePath.replace(/\0/g, "").trim();
  if (!cleaned) {
    throw new Error(i18n.t("error.noFilePath"));
  }
  if (!path.isAbsolute(cleaned)) {
    throw new Error(i18n.t("error.invalidPath"));
  }

  const resolved = path.resolve(cleaned);
  const targetResult = await canonicalizeExistingOrNearestAncestorWithStatus(resolved);
  const normalizedTarget = normalizeForComparison(targetResult.canonicalPath);
  const [sensitive, permitted] = await Promise.all([
    isSensitiveHostPath(normalizedTarget, options),
    isInAllowedRoot(normalizedTarget, options, mode),
  ]);
  if (sensitive || !permitted) {
    throw new HostTextFileAccessDeniedError();
  }

  return targetResult;
}

export async function assertAllowedHostFilePath(
  absolutePath: string,
  options: HostTextFileAccessOptions,
  mode: HostTextFileAccessMode = "read",
): Promise<string> {
  const { canonicalPath } = await assertAllowedHostFilePathWithStatus(absolutePath, options, mode);
  return canonicalPath;
}

export async function resolveHostTextFilePath(
  absolutePath: string,
  options: HostTextFileAccessOptions,
  mode: HostTextFileAccessMode = "read",
): Promise<string> {
  const result = await assertAllowedHostFilePathWithStatus(absolutePath, options, mode);
  if (!result.exists) {
    throw result.enoentError ?? (await realpath(result.canonicalPath));
  }
  return result.canonicalPath;
}

export async function statHostTextFile(
  absolutePath: string,
  options: HostTextFileAccessOptions,
): Promise<HostTextFileStatResult> {
  const cleaned = absolutePath.replace(/\0/g, "").trim();
  if (!cleaned || !path.isAbsolute(cleaned)) {
    return { exists: false, isFile: false };
  }
  const canonical = await assertAllowedHostFilePath(cleaned, options, "read");
  try {
    const fileStat = await stat(canonical);
    return { exists: true, isFile: fileStat.isFile() };
  } catch {
    return { exists: false, isFile: false };
  }
}

export async function readHostTextFile(
  absolutePath: string,
  options: HostTextFileAccessOptions,
): Promise<WorkspaceReadTextFileResult> {
  const filePath = await resolveHostTextFilePath(absolutePath, options, "read");
  let fileStat;
  try {
    fileStat = await stat(filePath);
  } catch {
    throw new Error(i18n.t("error.fileNotAccessible"));
  }
  if (!fileStat.isFile()) {
    throw new Error(i18n.t("error.notAFile"));
  }
  if (
    fileStat.size >
    (hasSupportedImageExtension(filePath)
      ? WORKSPACE_IMAGE_FILE_MAX_BYTES
      : WORKSPACE_TEXT_FILE_MAX_BYTES)
  ) {
    throw new Error(i18n.t("error.fileTooLarge"));
  }
  const buffer = await readFile(filePath);
  return workspaceTextFileResultFromBuffer(buffer, filePath);
}

export async function writeHostTextFile(
  absolutePath: string,
  text: string,
  options: HostTextFileAccessOptions,
): Promise<void> {
  const filePath = await resolveHostTextFilePath(absolutePath, options, "write");
  let fileStat;
  try {
    fileStat = await stat(filePath);
  } catch {
    throw new Error(i18n.t("error.fileNotAccessible"));
  }
  if (!fileStat.isFile()) {
    throw new Error(i18n.t("error.onlyRegularFile"));
  }
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes > WORKSPACE_TEXT_FILE_MAX_BYTES) {
    throw new Error(i18n.t("error.contentTooLarge"));
  }
  await writeFile(filePath, text, "utf8");
}
