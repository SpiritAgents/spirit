import { globSync, readFileSync } from "node:fs";
import path from "node:path";

import type { EvalModelSpec } from "./types.js";

const FALLBACK_COLORS = [
  "#059669",
  "#2563EB",
  "#D97706",
  "#DC2626",
  "#7C3AED",
  "#0284C7",
  "#0D9488",
  "#E11D48",
];

/** USD per token, based on Vercel AI Gateway prices checked on 2026-12-01. */
export const EVAL_MODELS: EvalModelSpec[] = [
  {
    id: "anthropic/claude-opus-5.6",
    providerId: "vercel-ai-gateway",
    apiKeyEnv: "AI_GATEWAY_API_KEY",
    label: "Claude Opus 5.6",
    shortLabel: "Opus 5.6",
    defaultSelected: false,
    effort: "high",
    color: "#D97706",
    pricing: { input: 4e-6, output: 20e-6, cacheRead: 0.2e-6, cacheWrite: 5e-6 },
  },
  {
    id: "openai/gpt-6.3-astra",
    providerId: "vercel-ai-gateway",
    apiKeyEnv: "AI_GATEWAY_API_KEY",
    label: "GPT-6.3 Astra",
    shortLabel: "GPT-6.3",
    defaultSelected: false,
    effort: "high",
    color: "#059669",
    pricing: { input: 8e-6, output: 40e-6, cacheRead: 0.4e-6, cacheWrite: 10e-6 },
  },
  {
    id: "anthropic/claude-opus-5.5",
    providerId: "vercel-ai-gateway",
    apiKeyEnv: "AI_GATEWAY_API_KEY",
    defaultSelected: true,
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
    providerId: "vercel-ai-gateway",
    apiKeyEnv: "AI_GATEWAY_API_KEY",
    defaultSelected: true,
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
    providerId: "vercel-ai-gateway",
    apiKeyEnv: "AI_GATEWAY_API_KEY",
    defaultSelected: true,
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
    providerId: "vercel-ai-gateway",
    apiKeyEnv: "AI_GATEWAY_API_KEY",
    defaultSelected: true,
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
    providerId: "vercel-ai-gateway",
    apiKeyEnv: "AI_GATEWAY_API_KEY",
    defaultSelected: true,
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
  {
    id: "openai-direct/gpt-6.2-astra",
    modelName: "gpt-6.2-astra",
    providerId: "openai",
    apiKeyEnv: "OPENAI_API_KEY",
    defaultSelected: false,
    label: "GPT-6.2 Astra (OpenAI)",
    shortLabel: "GPT-6.2 (OAI)",
    effort: "high",
    color: "#047857",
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
    id: "moonshot-ai/kimi-k3.1-pro",
    modelName: "kimi-k3.1-pro",
    providerId: "moonshot-ai",
    apiKeyEnv: "MOONSHOT_API_KEY",
    defaultSelected: false,
    label: "Kimi K3.1 Pro (Moonshot)",
    shortLabel: "Kimi (Moonshot)",
    effort: "max",
    color: "#6D28D9",
    pricing: {
      input: 2.0 / 1_000_000,
      output: 10.0 / 1_000_000,
      cacheRead: 0.2 / 1_000_000,
      cacheWrite: 0,
    },
  },
  {
    id: "deepseek/deepseek-chat",
    modelName: "deepseek-chat",
    providerId: "deepseek",
    apiKeyEnv: "DEEPSEEK_API_KEY",
    defaultSelected: false,
    label: "DeepSeek Chat",
    shortLabel: "DeepSeek Chat",
    color: "#0284C7",
    pricing: {
      input: 0.28 / 1_000_000,
      output: 0.42 / 1_000_000,
      cacheRead: 0.028 / 1_000_000,
      cacheWrite: 0,
    },
  },
  {
    id: "z-ai/glm-5",
    modelName: "glm-5",
    providerId: "z-ai",
    apiKeyEnv: "Z_AI_API_KEY",
    defaultSelected: false,
    label: "GLM-5 (Z.ai)",
    shortLabel: "GLM-5 (Z.ai)",
    color: "#0D9488",
    pricing: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
    },
  },
];

export function defaultEvalModels(): EvalModelSpec[] {
  return EVAL_MODELS.filter((m) => m.defaultSelected !== false);
}

interface ProviderContribution {
  id: string;
  credentialSlots?: Array<{ key?: string; envHint?: string }>;
  configSchema?: { properties?: Record<string, unknown> };
}

export interface ResolvedEvalProvider {
  extensionId: string;
  apiKeyEnv: string | undefined;
  configProperties: Record<string, unknown> | undefined;
}

const MAX_CACHED_PROVIDER_MANIFEST_ROOTS = 32;
const providerManifestIndexCache = new Map<string, Map<string, ResolvedEvalProvider>>();

function buildProviderManifestIndex(repoRoot: string): Map<string, ResolvedEvalProvider> {
  const index = new Map<string, ResolvedEvalProvider>();
  const manifests = globSync("extensions/providers/*/spirit-extension.json", {
    cwd: repoRoot,
  }).sort();
  for (const file of manifests) {
    let extension: {
      sourceId: string;
      name: string;
      manifest?: { contributes?: { providers?: ProviderContribution[] } };
    };
    try {
      extension = JSON.parse(readFileSync(path.join(repoRoot, file), "utf8"));
    } catch {
      continue;
    }
    const providers = extension?.manifest?.contributes?.providers;
    if (!Array.isArray(providers) || extension.sourceId !== "built-in" || !extension.name) continue;
    for (const provider of providers) {
      if (!provider?.id || index.has(provider.id)) continue;
      const slots = provider.credentialSlots;
      const slot = slots?.find((item) => item.key === "apiKey") ?? slots?.[0];
      index.set(provider.id, {
        extensionId: `${extension.sourceId}/${extension.name}`,
        apiKeyEnv: typeof slot?.envHint === "string" ? slot.envHint.trim() || undefined : undefined,
        configProperties: provider.configSchema?.properties,
      });
    }
  }
  return index;
}

export function clearEvalProviderCache(): void {
  providerManifestIndexCache.clear();
}

export function resolveEvalProvider(
  repoRoot: string,
  providerId: string,
): ResolvedEvalProvider | undefined {
  const normalizedRoot = path.resolve(repoRoot);
  let index = providerManifestIndexCache.get(normalizedRoot);
  if (index) {
    providerManifestIndexCache.delete(normalizedRoot);
    providerManifestIndexCache.set(normalizedRoot, index);
  } else {
    index = buildProviderManifestIndex(normalizedRoot);
    providerManifestIndexCache.set(normalizedRoot, index);
    while (providerManifestIndexCache.size > MAX_CACHED_PROVIDER_MANIFEST_ROOTS) {
      const oldest = providerManifestIndexCache.keys().next().value;
      if (oldest === undefined) break;
      providerManifestIndexCache.delete(oldest);
    }
  }
  const entry = index.get(providerId);
  return entry ? { ...entry } : undefined;
}

export function resolveProviderApiKeyEnv(repoRoot: string, providerId: string): string | undefined {
  return resolveEvalProvider(repoRoot, providerId)?.apiKeyEnv;
}

/** Resolve a catalog ID or provider:model selector with an optional @effort suffix. */
export function resolveModelSpec(
  rawSelector: string,
  options?: { repoRoot?: string; effortOverride?: string; colorIndex?: number },
): EvalModelSpec {
  const trimmed = rawSelector.trim();
  if (!trimmed) {
    throw new Error("Model selector cannot be empty.");
  }

  let selector = trimmed;
  let inlineEffort: string | undefined;
  const atIndex = trimmed.lastIndexOf("@");
  if (atIndex > 0 && atIndex < trimmed.length - 1) {
    selector = trimmed.slice(0, atIndex);
    inlineEffort = trimmed.slice(atIndex + 1);
  }

  const effectiveEffort = options?.effortOverride ?? inlineEffort;
  const catalogMatch = EVAL_MODELS.find((m) => m.id === selector);
  if (catalogMatch) {
    if (effectiveEffort !== undefined) {
      return {
        ...catalogMatch,
        effort: effectiveEffort,
      };
    }
    return catalogMatch;
  }

  const colonIndex = selector.indexOf(":");
  if (colonIndex > 0 && colonIndex < selector.length - 1) {
    const providerId = selector.slice(0, colonIndex).trim();
    const modelName = selector.slice(colonIndex + 1).trim();
    const apiKeyEnv =
      (options?.repoRoot ? resolveProviderApiKeyEnv(options.repoRoot, providerId) : undefined) ??
      `${providerId.toUpperCase().replaceAll(/[^A-Z0-9]+/gu, "_")}_API_KEY`;
    const color = FALLBACK_COLORS[(options?.colorIndex ?? 0) % FALLBACK_COLORS.length] ?? "#2563EB";
    const shortName = modelName.split("/").at(-1) ?? modelName;
    return {
      id: selector,
      modelName,
      providerId,
      apiKeyEnv,
      defaultSelected: false,
      label: `${shortName} (${providerId})`,
      shortLabel: shortName,
      ...(effectiveEffort !== undefined ? { effort: effectiveEffort } : {}),
      color,
    };
  }

  throw new Error(
    `Unknown model: "${rawSelector}". Use a catalog ID (${EVAL_MODELS.map((m) => m.id).join(", ")}) or "<providerId>:<modelName>[@effort]".`,
  );
}

export function resolveSelectedModels(
  requestedIds: string[] | undefined,
  options?: { repoRoot?: string; effortOverride?: string },
): EvalModelSpec[] {
  if (!requestedIds || requestedIds.length === 0) {
    return defaultEvalModels().map((m) =>
      options?.effortOverride !== undefined ? { ...m, effort: options.effortOverride } : m,
    );
  }
  if (requestedIds.length === 1 && requestedIds[0] === "all") {
    return EVAL_MODELS.map((m) =>
      options?.effortOverride !== undefined ? { ...m, effort: options.effortOverride } : m,
    );
  }
  return requestedIds.map((selector, idx) =>
    resolveModelSpec(selector, {
      ...(options?.repoRoot !== undefined ? { repoRoot: options.repoRoot } : {}),
      ...(options?.effortOverride !== undefined ? { effortOverride: options.effortOverride } : {}),
      colorIndex: idx,
    }),
  );
}

export function computeRoundCostUsd(
  modelSpec: EvalModelSpec | undefined,
  usage:
    | {
        inputTokens?: number;
        cachedInputTokens?: number;
        cacheWriteTokens?: number;
        outputTokens?: number;
      }
    | null
    | undefined,
): number {
  if (!usage || !modelSpec?.pricing) return 0;
  const p = modelSpec.pricing;
  const inputTokens = Math.max(0, Number(usage.inputTokens ?? 0));
  const cachedTokens = Math.min(inputTokens, Math.max(0, Number(usage.cachedInputTokens ?? 0)));
  const uncachedInput = Math.max(0, inputTokens - cachedTokens);
  const outputTokens = Math.max(0, Number(usage.outputTokens ?? 0));

  const isLong = Boolean(p.longContextThreshold && inputTokens >= p.longContextThreshold);
  const inputRate = isLong && p.longContextInput !== undefined ? p.longContextInput : p.input;
  const outputRate = isLong && p.longContextOutput !== undefined ? p.longContextOutput : p.output;
  const cacheReadRate =
    isLong && p.longContextCacheRead !== undefined ? p.longContextCacheRead : p.cacheRead;

  const written = Math.min(uncachedInput, Math.max(0, usage.cacheWriteTokens ?? 0));
  return (
    (uncachedInput - written) * inputRate +
    written * (p.cacheWrite || inputRate) +
    cachedTokens * cacheReadRate +
    outputTokens * outputRate
  );
}
