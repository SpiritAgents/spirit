import type { BigIntStats } from "node:fs";

export interface StatCacheFingerprint {
  dev: bigint;
  ino: bigint;
  size: bigint;
  mtimeNs: bigint;
  ctimeNs: bigint;
}

// Files modified within a coarse filesystem timestamp tick may share identical (mtimeNs, ctimeNs, size)
// after an in-place same-size edit; follow Git's racy-index rule and re-read until older than this window.
export const RACY_STAT_WINDOW_NS = 50_000_000n;

export function isStatFreshForCache(stats: BigIntStats): boolean {
  const nowNs = BigInt(Date.now()) * 1_000_000n;
  return (
    nowNs - stats.mtimeNs >= RACY_STAT_WINDOW_NS && nowNs - stats.ctimeNs >= RACY_STAT_WINDOW_NS
  );
}

export function matchesFreshStatCache(
  cached: StatCacheFingerprint | undefined,
  stats: BigIntStats,
): boolean {
  return (
    cached !== undefined &&
    isStatFreshForCache(stats) &&
    cached.dev === stats.dev &&
    cached.ino === stats.ino &&
    cached.size === stats.size &&
    cached.mtimeNs === stats.mtimeNs &&
    cached.ctimeNs === stats.ctimeNs
  );
}
