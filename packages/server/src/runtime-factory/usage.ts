import type { ProviderUsage } from "@spiritagent/provider";

function valid(value: number | undefined): value is number {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0;
}

/** Usage events and the final result are snapshots of the same call, not deltas.
 * Some final results omit details reported earlier in the stream. */
export function updateUsage(previous: ProviderUsage | undefined, next: ProviderUsage) {
  if (!valid(next.inputTokens) || !valid(next.outputTokens)) return previous;
  // The stream bridge and context-only ACP updates use empty totals when unmeasured.
  if (
    !next.inputTokens &&
    !next.outputTokens &&
    !valid(next.reasoningTokens) &&
    !valid(next.cacheReadTokens) &&
    !valid(next.cacheWriteTokens)
  )
    return previous;
  const usage: ProviderUsage = {
    ...previous,
    inputTokens: next.inputTokens,
    outputTokens: next.outputTokens,
  };
  if (valid(next.reasoningTokens)) usage.reasoningTokens = next.reasoningTokens;
  if (valid(next.cacheReadTokens)) usage.cacheReadTokens = next.cacheReadTokens;
  if (valid(next.cacheWriteTokens)) usage.cacheWriteTokens = next.cacheWriteTokens;
  return usage;
}
