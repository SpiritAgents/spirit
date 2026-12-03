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
  "plans",
  "rules",
  "skills",
  "dreams",
  "hooks",
  "sessions",
  "web-view-downloads",
] as const;

const WRITABLE_SPIRIT_DATA_SUBDIRS = ["plans", "rules", "skills", "dreams", "hooks"] as const;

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

function isPathInsideOrEqual(root: string, target: string): boolean {
  const normalizedRoot = normalizeForComparison(root);
  const normalizedTarget = normalizeForComparison(target);
  const relative = path.relative(normalizedRoot, normalizedTarget);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

async function canonicalizeExistingOrNearestAncestor(targetPath: string): Promise<string> {
  const resolved = path.resolve(targetPath);
  try {
    return await realpath(resolved);
  } catch (error) {
    if (
      typeof error !== "object" ||
      error === null ||
      !("code" in error) ||
      (error as NodeJS.ErrnoException).code !== "ENOENT"
    ) {
      throw error;
    }
  }

  const trailingSegments: string[] = [];
  let current = resolved;
  while (true) {
    const parent = path.dirname(current);
    if (parent === current) {
      return resolved;
    }
    trailingSegments.unshift(path.basename(current));
    current = parent;
    try {
      const canonicalAncestor = await realpath(current);
      return path.join(canonicalAncestor, ...trailingSegments);
    } catch (error) {
      if (
        typeof error !== "object" ||
        error === null ||
        !("code" in error) ||
        (error as NodeJS.ErrnoException).code !== "ENOENT"
      ) {
        return resolved;
      }
    }
  }
}

async function resolveCanonicalAllowedRoots(
  options: HostTextFileAccessOptions,
  mode: HostTextFileAccessMode,
): Promise<string[]> {
  const candidates: string[] = [];
  for (const root of options.allowedRoots) {
    const trimmed = root.trim();
    if (trimmed) {
      candidates.push(trimmed);
    }
  }
  const spiritDataDir = options.spiritDataDir?.trim();
  if (spiritDataDir) {
    const subdirs = mode === "write" ? WRITABLE_SPIRIT_DATA_SUBDIRS : READABLE_SPIRIT_DATA_SUBDIRS;
    for (const subdir of subdirs) {
      candidates.push(path.join(spiritDataDir, subdir));
    }
  }

  const resolvedRoots: string[] = [];
  for (const candidate of candidates) {
    const canonical = await canonicalizeExistingOrNearestAncestor(candidate).catch(() => undefined);
    if (canonical) {
      resolvedRoots.push(canonical);
    }
  }
  return resolvedRoots;
}

async function isSensitiveHostPath(
  canonicalTarget: string,
  options: HostTextFileAccessOptions,
): Promise<boolean> {
  const spiritDataDir = options.spiritDataDir?.trim();
  if (spiritDataDir) {
    const canonicalDataDir = await canonicalizeExistingOrNearestAncestor(spiritDataDir).catch(() =>
      path.resolve(spiritDataDir),
    );
    for (const entry of SENSITIVE_SPIRIT_DATA_ENTRIES) {
      if (isPathInsideOrEqual(path.join(canonicalDataDir, entry), canonicalTarget)) {
        return true;
      }
    }
  }

  const home = options.homeDir?.trim() || homedir();
  if (home) {
    const canonicalHome = await canonicalizeExistingOrNearestAncestor(home).catch(() =>
      path.resolve(home),
    );
    for (const entry of SENSITIVE_HOME_ENTRIES) {
      if (isPathInsideOrEqual(path.join(canonicalHome, entry), canonicalTarget)) {
        return true;
      }
    }
  }

  return false;
}

export async function assertAllowedHostFilePath(
  absolutePath: string,
  options: HostTextFileAccessOptions,
  mode: HostTextFileAccessMode = "read",
): Promise<string> {
  const cleaned = absolutePath.replace(/\0/g, "").trim();
  if (!cleaned) {
    throw new Error(i18n.t("error.noFilePath"));
  }
  if (!path.isAbsolute(cleaned)) {
    throw new Error(i18n.t("error.invalidPath"));
  }

  const resolved = path.resolve(cleaned);
  const canonicalTarget = await canonicalizeExistingOrNearestAncestor(resolved);
  if (await isSensitiveHostPath(canonicalTarget, options)) {
    throw new HostTextFileAccessDeniedError();
  }

  const allowedRoots = await resolveCanonicalAllowedRoots(options, mode);
  const permitted = allowedRoots.some((root) => isPathInsideOrEqual(root, canonicalTarget));
  if (!permitted) {
    throw new HostTextFileAccessDeniedError();
  }

  return canonicalTarget;
}

export async function resolveHostTextFilePath(
  absolutePath: string,
  options: HostTextFileAccessOptions,
  mode: HostTextFileAccessMode = "read",
): Promise<string> {
  const canonical = await assertAllowedHostFilePath(absolutePath, options, mode);
  return realpath(canonical);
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
