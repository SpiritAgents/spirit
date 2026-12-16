function shuffleInPlace<T>(items: T[], random: () => number): T[] {
  for (let i = items.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

/**
 * Picks the next visible row of `slotCount` unique connectors from `pool`.
 *
 * - When `pool.length > slotCount`, unseen connectors (not in `previous`) are prioritized
 *   before filling any remaining slots from `previous`, avoiding same-slot repeats.
 * - When `pool.length === slotCount`, produces a random derangement so every slot
 *   transitions to a different connector on each rotation wave.
 */
export function pickNextConnectorOrder<T>(
  pool: readonly T[],
  previous: readonly T[],
  slotCount: number,
  random: () => number = Math.random,
): T[] {
  const count = Math.min(slotCount, pool.length);
  if (count <= 1) {
    return pool.slice(0, count);
  }

  const previousSet = new Set(previous);
  const unseen = shuffleInPlace(
    pool.filter((item) => !previousSet.has(item)),
    random,
  );
  const seen = shuffleInPlace(
    pool.filter((item) => previousSet.has(item)),
    random,
  );

  // Build candidate set prioritizing unseen entries when the pool grows beyond slotCount.
  const selected = [...unseen, ...seen].slice(0, count);

  // Arrange selected items so no slot repeats its previous connector.
  for (let attempt = 0; attempt < 24; attempt += 1) {
    const candidate = shuffleInPlace([...selected], random);
    if (candidate.every((item, index) => item !== previous[index])) {
      return candidate;
    }
  }

  // Deterministic fallback: resolve any fixed points via adjacent swap.
  const fallback = [...selected];
  for (let i = 0; i < fallback.length; i += 1) {
    if (fallback[i] === previous[i]) {
      const swapIndex = (i + 1) % fallback.length;
      [fallback[i], fallback[swapIndex]] = [fallback[swapIndex], fallback[i]];
    }
  }
  return fallback;
}
