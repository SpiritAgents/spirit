import { createAnthropic } from "@ai-sdk/anthropic";
import type { ToolSet } from "ai";

import {
  classifyHttpStatus,
  ProviderContractError,
  type EffortToken,
  type JsonObject,
  type ModelCapability,
  type ModelProfile,
  type ModelThinkingProfile,
  type ProviderImplementation,
  type ProviderInstance,
  type ProviderInstanceContext,
} from "@spiritagent/provider";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";
import { createMessagesPreset } from "@spiritagent/provider/presets/messages";

import { DEFAULT_ANTHROPIC_BASE_URL, migrateLegacyAnthropicConfig } from "./migrate.js";

export const ANTHROPIC_PROVIDER_ID = "anthropic";

const ANTHROPIC_API_VERSION = "2023-06-01";
const ANTHROPIC_EFFORT_LEVELS: readonly EffortToken[] = ["low", "medium", "high", "xhigh", "max"];

export interface AnthropicProviderConfig {
  baseUrl: string;
  webSearchEnabled: boolean;
}

export function readAnthropicProviderConfig(config: JsonObject): AnthropicProviderConfig {
  const rawBaseUrl = typeof config.baseUrl === "string" ? config.baseUrl.trim() : "";
  const baseUrl = (rawBaseUrl || DEFAULT_ANTHROPIC_BASE_URL).replace(/\/+$/u, "");
  const webSearchEnabled =
    typeof config.webSearchEnabled === "boolean" ? config.webSearchEnabled : true;
  return { baseUrl, webSearchEnabled };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function readOptionalTrimmedString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function readPositiveInteger(record: Record<string, unknown>, key: string): number | undefined {
  const value = record[key];
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return undefined;
  }
  return Math.floor(value);
}

function capabilitySupported(value: unknown): boolean | undefined {
  const record = asRecord(value);
  return typeof record?.supported === "boolean" ? record.supported : undefined;
}

function readAnthropicSupportedEfforts(capabilities: unknown): EffortToken[] | undefined {
  const caps = asRecord(capabilities);
  const effort = asRecord(caps?.effort);
  if (!effort) {
    return undefined;
  }
  if (capabilitySupported(effort) === false) {
    return [];
  }
  return ANTHROPIC_EFFORT_LEVELS.filter((level) => capabilitySupported(effort[level]) === true);
}

function readAnthropicThinkingProfile(capabilities: unknown): ModelThinkingProfile | undefined {
  const caps = asRecord(capabilities);
  const thinking = asRecord(caps?.thinking);
  if (!thinking || capabilitySupported(thinking) !== true) {
    return undefined;
  }
  const types = asRecord(thinking.types);
  const supportsDisabled = capabilitySupported(types?.disabled);
  const supportsEnabled =
    capabilitySupported(types?.enabled) === true || capabilitySupported(types?.adaptive) === true;
  if (supportsEnabled && supportsDisabled !== false) {
    return { switchable: true };
  }
  if (supportsEnabled && supportsDisabled === false) {
    return { always: true };
  }
  return { switchable: true };
}

export function parseAnthropicCatalogPayload(payload: unknown): ModelProfile[] {
  const page = asRecord(payload);
  const raw = page?.data;
  if (!Array.isArray(raw)) {
    return [];
  }

  const seen = new Set<string>();
  const profiles: ModelProfile[] = [];
  for (const item of raw) {
    const record = asRecord(item);
    const id = readOptionalTrimmedString(record?.id);
    if (!id || seen.has(id) || !record) {
      continue;
    }
    seen.add(id);

    const capabilities: ModelCapability[] = ["languageModel"];
    const capsRecord = asRecord(record.capabilities);
    if (capabilitySupported(capsRecord?.image_input) === true) {
      capabilities.push("image");
    }

    const displayName = readOptionalTrimmedString(record.display_name);
    const contextLength = readPositiveInteger(record, "max_input_tokens");
    const outputLimit = readPositiveInteger(record, "max_tokens");
    const apiEfforts = readAnthropicSupportedEfforts(record.capabilities);
    const apiThinking = readAnthropicThinkingProfile(record.capabilities);

    const known = describeModelFromKnowledge(id, capabilities);
    const mergedCapabilities = known
      ? [...new Set<ModelCapability>([...known.capabilities, ...capabilities])]
      : capabilities;

    const effort =
      apiEfforts !== undefined
        ? apiEfforts.length > 0
          ? {
              values: apiEfforts,
              ...(known?.effort?.default && apiEfforts.includes(known.effort.default)
                ? { default: known.effort.default }
                : {}),
            }
          : undefined
        : known?.effort;

    const thinking = known?.thinking ?? apiThinking;

    const profile: ModelProfile = {
      ...(known ?? { name: id, capabilities: mergedCapabilities }),
      name: id,
      capabilities: mergedCapabilities,
      ...(displayName !== undefined ? { displayName } : {}),
      ...(contextLength !== undefined ? { contextLength } : {}),
      ...(outputLimit !== undefined ? { outputLimit } : {}),
      ...(effort !== undefined ? { effort } : {}),
      ...(thinking !== undefined ? { thinking } : {}),
    };
    if (apiEfforts !== undefined && apiEfforts.length === 0) {
      delete profile.effort;
    }
    profiles.push(profile);
  }
  return profiles;
}

function createAnthropicInstance(ctx: ProviderInstanceContext): ProviderInstance {
  const parsed = readAnthropicProviderConfig(ctx.config);

  const requireApiKey = async (): Promise<string> => {
    const key = (await ctx.credentials.get("apiKey"))?.trim();
    if (!key) {
      throw new ProviderContractError({
        kind: "auth",
        retryable: false,
        message: "Anthropic API key is not configured.",
      });
    }
    return key;
  };

  const toolClient = createAnthropic({
    baseURL: parsed.baseUrl,
    apiKey: "placeholder",
    fetch: ctx.fetch,
  });

  const preset = createMessagesPreset(ctx, {
    baseUrl: parsed.baseUrl,
    apiKey: requireApiKey,
    buildExtraTools: (request): ToolSet | undefined => {
      if (!parsed.webSearchEnabled || request.purpose !== "agent") {
        return undefined;
      }
      return {
        web_search: toolClient.tools.webSearch_20250305(),
      };
    },
    isProviderBuiltinToolName: (name) => name === "web_search" || name.startsWith("web_search_"),
    providerBuiltinToolLabel: (name) =>
      name === "web_search" || name.startsWith("web_search_") ? "Web Search" : name,
  });

  async function fetchModelsPage(
    signal: AbortSignal,
    options: { limit: number; afterId?: string },
  ): Promise<unknown> {
    const apiKey = await requireApiKey();
    const url = new URL(`${parsed.baseUrl}/models`);
    url.searchParams.set("limit", String(options.limit));
    if (options.afterId !== undefined) {
      url.searchParams.set("after_id", options.afterId);
    }

    let response: Response;
    try {
      response = await ctx.fetch(url.toString(), {
        method: "GET",
        headers: {
          Accept: "application/json",
          "anthropic-version": ANTHROPIC_API_VERSION,
          "x-api-key": apiKey,
        },
        signal,
      });
    } catch (error) {
      throw new ProviderContractError(
        {
          kind: signal.aborted ? "aborted" : "network",
          retryable: !signal.aborted,
          message: `Failed to reach Anthropic models endpoint: ${error instanceof Error ? error.message : String(error)}`,
        },
        { cause: error },
      );
    }

    if (!response.ok) {
      const body = await response.text().catch(() => "");
      const { kind, retryable } = classifyHttpStatus(response.status);
      throw new ProviderContractError({
        kind,
        retryable,
        message: body.trim() || `Anthropic models request failed with HTTP ${response.status}.`,
        detail: { status: response.status },
      });
    }
    return response.json();
  }

  return {
    chat: preset.chat,
    jsonSchema: preset.jsonSchema,
    catalog: {
      async list(signal) {
        const seenCursors = new Set<string>();
        const byId = new Map<string, ModelProfile>();
        let afterId: string | undefined;

        for (;;) {
          const payload = await fetchModelsPage(signal, {
            limit: 1000,
            ...(afterId !== undefined ? { afterId } : {}),
          });
          for (const profile of parseAnthropicCatalogPayload(payload)) {
            if (!byId.has(profile.name)) {
              byId.set(profile.name, profile);
            }
          }

          const page = asRecord(payload);
          if (page?.has_more !== true) {
            break;
          }
          const cursor = readOptionalTrimmedString(page.last_id);
          if (!cursor || seenCursors.has(cursor)) {
            throw new ProviderContractError({
              kind: "server",
              retryable: false,
              message: "Anthropic model listing pagination cursor is invalid or repeated.",
            });
          }
          seenCursors.add(cursor);
          afterId = cursor;
        }

        return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
      },
    },
    describeModel(name: string) {
      return describeModelFromKnowledge(name);
    },
    async testConnection(signal: AbortSignal): Promise<void> {
      await fetchModelsPage(signal, { limit: 1 });
    },
  };
}

export const anthropicProvider: ProviderImplementation = {
  createInstance(ctx) {
    return createAnthropicInstance(ctx);
  },
  migrateLegacyConfig(input) {
    return migrateLegacyAnthropicConfig(input);
  },
};

export function activate() {
  return {
    providers: {
      [ANTHROPIC_PROVIDER_ID]: anthropicProvider,
    },
  };
}
