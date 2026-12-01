/**
 * Candidate models, reasoning effort targets, and live Vercel AI Gateway pricing (USD per token).
 * Verified against https://ai-gateway.vercel.sh/v1/models on 2026-12-01.
 */
export const CODE_MODE_EVAL_MODELS = [
  {
    id: "anthropic/claude-opus-5.5",
    label: "Claude Opus 5.5",
    shortLabel: "Opus 5.5",
    effort: "high",
    color: "#D97706",
    pricing: {
      input: 4.0 / 1_000_000,
      output: 20.0 / 1_000_000,
      cacheRead: 0.2 / 1_000_000,
      cacheWrite: 5.0 / 1_000_000,
    },
  },
  {
    id: "anthropic/claude-fable-5.2",
    label: "Claude Fable 5.2",
    shortLabel: "Fable 5.2",
    effort: "high",
    color: "#DC2626",
    pricing: {
      input: 8.0 / 1_000_000,
      output: 40.0 / 1_000_000,
      cacheRead: 0.2 / 1_000_000,
      cacheWrite: 10.0 / 1_000_000,
    },
  },
  {
    id: "openai/gpt-6.2-astra",
    label: "GPT-6.2 Astra",
    shortLabel: "GPT-6.2 Astra",
    effort: "high",
    color: "#059669",
    pricing: {
      input: 8.0 / 1_000_000,
      output: 40.0 / 1_000_000,
      cacheRead: 0.4 / 1_000_000,
      cacheWrite: 10.0 / 1_000_000,
      longContextThreshold: 272_001,
      longContextInput: 16.0 / 1_000_000,
      longContextOutput: 60.0 / 1_000_000,
      longContextCacheRead: 0.8 / 1_000_000,
    },
  },
  {
    id: "google/gemini-4-neon",
    label: "Gemini 4 Neon",
    shortLabel: "Gemini 4 Neon",
    effort: "high",
    color: "#2563EB",
    pricing: {
      input: 3.0 / 1_000_000,
      output: 15.0 / 1_000_000,
      cacheRead: 0.15 / 1_000_000,
      cacheWrite: 0,
    },
  },
  {
    id: "moonshotai/kimi-k3.1-pro",
    label: "Kimi K3.1 Pro",
    shortLabel: "Kimi K3.1 Pro",
    effort: "max",
    color: "#7C3AED",
    pricing: {
      input: 2.0 / 1_000_000,
      output: 10.0 / 1_000_000,
      cacheRead: 0.2 / 1_000_000,
      cacheWrite: 0,
    },
  },
];

export const CODE_MODE_EVAL_MODES = ["function-calling", "hybrid", "code-mode"];

export function computeRoundCostUsd(modelSpec, usage) {
  if (!usage) return 0;
  const p = modelSpec.pricing;
  const inputTokens = Math.max(0, Number(usage.inputTokens ?? 0));
  const cachedTokens = Math.min(inputTokens, Math.max(0, Number(usage.cachedInputTokens ?? 0)));
  const uncachedInput = Math.max(0, inputTokens - cachedTokens);
  const outputTokens = Math.max(0, Number(usage.outputTokens ?? 0));

  const isLong = p.longContextThreshold && inputTokens >= p.longContextThreshold;
  const inputRate = isLong ? p.longContextInput : p.input;
  const outputRate = isLong ? p.longContextOutput : p.output;
  const cacheReadRate = isLong ? p.longContextCacheRead : p.cacheRead;

  return uncachedInput * inputRate + cachedTokens * cacheReadRate + outputTokens * outputRate;
}
