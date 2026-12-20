import { randomBytes, timingSafeEqual } from "node:crypto";
import type { BigIntStats } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";

import { writeFileAtomic } from "@spiritagent/config/atomic-file";

const TOKEN_FILE_NAME = "server.token";
const TOKEN_BYTES = 32;
const RACY_STAT_WINDOW_MS = 25;
const MAX_CACHED_TOKEN_PATHS = 64;

interface CachedTokenEntry {
  readonly statKey: string;
  readonly token: string | null;
}

const tokenCache = new Map<string, CachedTokenEntry>();
let tokenCacheGeneration = 0;

function statSignature(stats: BigIntStats): string {
  return `${stats.mtimeNs}:${stats.ctimeNs}:${stats.size}:${stats.ino}`;
}

function isSettledStat(stats: BigIntStats, nowMs = Date.now()): boolean {
  const mtimeMs = Number(stats.mtimeNs / 1_000_000n);
  return mtimeMs <= nowMs && nowMs - mtimeMs >= RACY_STAT_WINDOW_MS;
}

function setCachedToken(filePath: string, entry: CachedTokenEntry): void {
  if (tokenCache.size >= MAX_CACHED_TOKEN_PATHS && !tokenCache.has(filePath)) {
    const oldestKey = tokenCache.keys().next().value;
    if (oldestKey !== undefined) {
      tokenCache.delete(oldestKey);
    }
  }
  tokenCache.set(filePath, entry);
}

export function tokenFilePath(dataDir: string): string {
  return join(dataDir, TOKEN_FILE_NAME);
}

/**
 * Reads the home-level bearer token, creating it (mode 0600) on first use.
 * All daemon instances under one Spirit data dir share this token; rotating
 * it takes effect for new connections as daemons re-read it per handshake.
 */
export async function loadOrCreateToken(dataDir: string): Promise<string> {
  const existing = await readCurrentToken(dataDir);
  if (existing !== null) {
    return existing;
  }
  return rotateToken(dataDir);
}

export async function rotateToken(dataDir: string): Promise<string> {
  const path = tokenFilePath(dataDir);
  const token = randomBytes(TOKEN_BYTES).toString("base64url");
  tokenCacheGeneration += 1;
  tokenCache.delete(path);
  await writeFileAtomic(path, `${token}\n`, { mode: 0o600 });
  tokenCacheGeneration += 1;
  tokenCache.delete(path);
  return token;
}

/** Re-reads the token from disk (stat-cached) so `rotate-token` applies to new handshakes. */
export async function readCurrentToken(dataDir: string): Promise<string | null> {
  const path = tokenFilePath(dataDir);
  const preGeneration = tokenCacheGeneration;
  try {
    const preStat = await stat(path, { bigint: true });
    const preKey = statSignature(preStat);
    const cached = tokenCache.get(path);
    if (cached && cached.statKey === preKey && tokenCacheGeneration === preGeneration) {
      return cached.token;
    }
    const raw = (await readFile(path, "utf8")).trim();
    const token = raw.length > 0 ? raw : null;
    const postStat = await stat(path, { bigint: true });
    const postKey = statSignature(postStat);
    if (tokenCacheGeneration === preGeneration && preKey === postKey && isSettledStat(postStat)) {
      setCachedToken(path, { statKey: postKey, token });
    } else {
      tokenCache.delete(path);
    }
    return token;
  } catch {
    tokenCache.delete(path);
    return null;
  }
}

export function tokenEquals(presented: string, expected: string): boolean {
  const a = Buffer.from(presented, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}
