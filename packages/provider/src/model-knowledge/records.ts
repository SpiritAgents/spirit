import {
  loadModelKnowledgeSource,
  lookupModelKnowledgeSourceNormalized,
  normalizeModelKnowledgeModelId,
} from "./loader.js";
import type { CompiledModelKnowledgeSource, ModelKnowledgeDeclaration } from "./types.js";

import rawAmazonNova from "./amazon-nova.json" with { type: "json" };
import rawAnthropicClaude from "./anthropic-claude.json" with { type: "json" };
import rawDeepseek from "./deepseek.json" with { type: "json" };
import rawGoogleGemini from "./google-gemini.json" with { type: "json" };
import rawMetaMuse from "./meta-muse.json" with { type: "json" };
import rawMinimax from "./minimax.json" with { type: "json" };
import rawMoonshotKimi from "./moonshot-kimi.json" with { type: "json" };
import rawOpenaiGpt from "./openai-gpt.json" with { type: "json" };
import rawXaiGrok from "./xai-grok.json" with { type: "json" };
import rawXiaomi from "./xiaomi.json" with { type: "json" };
import rawZaiGlm from "./zai-glm.json" with { type: "json" };

export interface ModelKnowledgeSource extends CompiledModelKnowledgeSource {
  /** Data file name, also used as the load-error context. */
  readonly source: string;
}

interface LazyModelKnowledgeSourceEntry {
  readonly source: string;
  readonly raw: unknown;
  compiled?: ModelKnowledgeSource;
}

/**
 * Every bundled data file in deterministic alphabetical order. Compilation (schema validation and
 * regex compilation) happens lazily per source on first use instead of eagerly at module import.
 */
const LAZY_MODEL_KNOWLEDGE_SOURCES: readonly LazyModelKnowledgeSourceEntry[] = [
  { source: "amazon-nova.json", raw: rawAmazonNova },
  { source: "anthropic-claude.json", raw: rawAnthropicClaude },
  { source: "deepseek.json", raw: rawDeepseek },
  { source: "google-gemini.json", raw: rawGoogleGemini },
  { source: "meta-muse.json", raw: rawMetaMuse },
  { source: "minimax.json", raw: rawMinimax },
  { source: "moonshot-kimi.json", raw: rawMoonshotKimi },
  { source: "openai-gpt.json", raw: rawOpenaiGpt },
  { source: "xai-grok.json", raw: rawXaiGrok },
  { source: "xiaomi.json", raw: rawXiaomi },
  { source: "zai-glm.json", raw: rawZaiGlm },
];

function deepFreezeValue<T>(value: T): T {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) {
    return value;
  }
  Object.freeze(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      deepFreezeValue(value[i]);
    }
  } else {
    const record = value as Record<string, unknown>;
    for (const key in record) {
      if (Object.prototype.hasOwnProperty.call(record, key)) {
        deepFreezeValue(record[key]);
      }
    }
  }
  return value;
}

function getCompiledSource(index: number): ModelKnowledgeSource {
  const entry = LAZY_MODEL_KNOWLEDGE_SOURCES[index]!;
  if (entry.compiled === undefined) {
    const loaded = loadModelKnowledgeSource(entry.raw, entry.source);
    for (const record of loaded.records) {
      deepFreezeValue(record.declare);
    }
    if (loaded.defaults) {
      deepFreezeValue(loaded.defaults.declare);
    }
    entry.compiled = { source: entry.source, ...loaded };
  }
  return entry.compiled;
}

let allCompiledSources: readonly ModelKnowledgeSource[] | undefined;

/** Returns every bundled model-knowledge source in deterministic lookup order (lazily compiled). */
export function getModelKnowledgeSources(): readonly ModelKnowledgeSource[] {
  if (allCompiledSources === undefined) {
    const sources: ModelKnowledgeSource[] = [];
    for (let i = 0; i < LAZY_MODEL_KNOWLEDGE_SOURCES.length; i += 1) {
      sources.push(getCompiledSource(i));
    }
    allCompiledSources = Object.freeze(sources);
  }
  return allCompiledSources;
}

const MAX_LOOKUP_CACHE_ENTRIES = 4096;
const lookupCache = new Map<string, ModelKnowledgeDeclaration | undefined>();

function lookupNormalizedUncached(normalized: string): ModelKnowledgeDeclaration | undefined {
  if (normalized.length === 0) {
    return undefined;
  }

  for (let i = 0; i < LAZY_MODEL_KNOWLEDGE_SOURCES.length; i += 1) {
    const match = lookupModelKnowledgeSourceNormalized(getCompiledSource(i), normalized);
    if (match !== undefined) {
      return match;
    }
  }

  return undefined;
}

/** First matching declaration payload across all bundled data files; `undefined` when no record matches. */
export function lookupModelKnowledge(modelId: string): ModelKnowledgeDeclaration | undefined {
  const normalized = normalizeModelKnowledgeModelId(modelId);
  if (lookupCache.has(normalized)) {
    const cached = lookupCache.get(normalized);
    if (lookupCache.size > MAX_LOOKUP_CACHE_ENTRIES >>> 1) {
      lookupCache.delete(normalized);
      lookupCache.set(normalized, cached);
    }
    return cached;
  }

  const resolved = lookupNormalizedUncached(normalized);
  const frozen = resolved !== undefined ? deepFreezeValue(resolved) : undefined;
  if (lookupCache.size >= MAX_LOOKUP_CACHE_ENTRIES) {
    const oldestKey = lookupCache.keys().next().value;
    if (oldestKey !== undefined) {
      lookupCache.delete(oldestKey);
    }
  }
  lookupCache.set(normalized, frozen);
  return frozen;
}
