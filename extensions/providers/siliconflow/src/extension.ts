import {
  classifyHttpStatus,
  ProviderContractError,
  type ModelCapability,
  type ModelProfile,
  type ProviderImplementation,
  type ProviderInstance,
  type ProviderInstanceContext,
} from "@spiritagent/provider";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";
import { createMessagesPreset } from "@spiritagent/provider/presets/messages";
import { createChatCompletionsPreset } from "@spiritagent/provider/presets/chat-completions";

import {
  createSiliconFlowImageCapability,
  createSiliconFlowVideoCapability,
  type VideoPollTiming,
} from "./media.js";
import {
  migrateLegacySiliconFlowConfig,
  normalizeSiliconFlowProtocol,
  resolveSiliconFlowBaseUrl,
} from "./migrate.js";

export const SILICONFLOW_PROVIDER_ID = "siliconflow";

export type SiliconFlowModelListKind = "chat" | "image" | "video";

const SILICONFLOW_CATALOG_QUERIES: ReadonlyArray<{
  kind: SiliconFlowModelListKind;
  query: string;
}> = [
  { kind: "chat", query: "type=text&sub_type=chat" },
  { kind: "image", query: "type=image" },
  { kind: "video", query: "sub_type=text-to-video" },
];

function inferSiliconFlowVisionInputFromModelId(modelId: string): boolean {
  const normalized = modelId.trim().toLowerCase();
  return (
    normalized.includes("vl") ||
    normalized.includes("vision") ||
    normalized.includes("omni") ||
    normalized.includes("multimodal")
  );
}

export function parseSiliconFlowCatalogPayload(
  payload: unknown,
  kind: SiliconFlowModelListKind,
): ModelProfile[] {
  if (typeof payload !== "object" || payload === null) {
    return [];
  }
  const raw = (payload as { data?: unknown }).data;
  if (!Array.isArray(raw)) {
    return [];
  }

  const seen = new Set<string>();
  const profiles: ModelProfile[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) {
      continue;
    }
    const rawId = (item as { id?: unknown }).id;
    if (typeof rawId !== "string") {
      continue;
    }
    const id = rawId.trim();
    if (!id || seen.has(id)) {
      continue;
    }
    seen.add(id);

    const capabilities: ModelCapability[] = [];
    if (kind === "image") {
      capabilities.push("imageGeneration");
    } else if (kind === "video") {
      capabilities.push("videoGeneration");
    } else {
      capabilities.push("languageModel");
      if (inferSiliconFlowVisionInputFromModelId(id)) {
        capabilities.push("image");
      }
    }

    const known = kind === "chat" ? describeModelFromKnowledge(id, capabilities) : undefined;
    const mergedCapabilities = known
      ? [...new Set<ModelCapability>([...known.capabilities, ...capabilities])]
      : capabilities;

    profiles.push({
      ...(known ?? { name: id, capabilities: mergedCapabilities }),
      name: id,
      capabilities: mergedCapabilities,
    });
  }
  return profiles;
}

export function mergeSiliconFlowCatalogProfiles(profiles: readonly ModelProfile[]): ModelProfile[] {
  const byId = new Map<string, ModelProfile>();
  for (const profile of profiles) {
    const existing = byId.get(profile.name);
    if (!existing) {
      byId.set(profile.name, {
        ...profile,
        capabilities: [...profile.capabilities],
      });
      continue;
    }
    byId.set(profile.name, {
      ...existing,
      ...profile,
      capabilities: [
        ...new Set<ModelCapability>([...existing.capabilities, ...profile.capabilities]),
      ],
    });
  }
  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function createSiliconFlowInstance(
  ctx: ProviderInstanceContext,
  internalOptions?: { videoPollTiming?: VideoPollTiming },
): ProviderInstance {
  const baseUrl = resolveSiliconFlowBaseUrl(ctx.config);
  const protocol = normalizeSiliconFlowProtocol(
    typeof ctx.config.protocol === "string" ? ctx.config.protocol : undefined,
  );

  const requireApiKey = async (): Promise<string> => {
    const key = (await ctx.credentials.get("apiKey"))?.trim();
    if (!key) {
      throw new ProviderContractError({
        kind: "auth",
        retryable: false,
        message: "SiliconFlow API key is not configured.",
      });
    }
    return key;
  };

  const facets =
    protocol === "messages"
      ? createMessagesPreset(ctx, { baseUrl, apiKey: requireApiKey })
      : createChatCompletionsPreset(ctx, {
          name: "siliconflow",
          baseUrl,
          apiKey: requireApiKey,
        });

  const imageGeneration = createSiliconFlowImageCapability(ctx, {
    baseUrl,
    requireApiKey,
  });

  const videoGeneration = createSiliconFlowVideoCapability(ctx, {
    baseUrl,
    requireApiKey,
    ...(internalOptions?.videoPollTiming ? { pollTiming: internalOptions.videoPollTiming } : {}),
  });

  async function fetchModelsQuery(query: string, signal: AbortSignal): Promise<unknown> {
    const apiKey = await requireApiKey();
    let response: Response;
    try {
      response = await ctx.fetch(`${baseUrl}/models?${query}`, {
        method: "GET",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        signal,
      });
    } catch (error) {
      throw new ProviderContractError(
        {
          kind: signal.aborted ? "aborted" : "network",
          retryable: !signal.aborted,
          message: `Failed to reach SiliconFlow models endpoint: ${error instanceof Error ? error.message : String(error)}`,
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
        message: body.trim() || `SiliconFlow models request failed with HTTP ${response.status}.`,
        detail: { status: response.status },
      });
    }
    return response.json();
  }

  return {
    chat: facets.chat,
    jsonSchema: facets.jsonSchema,
    imageGeneration,
    videoGeneration,
    catalog: {
      async list(signal) {
        const allProfiles: ModelProfile[] = [];
        for (const { kind, query } of SILICONFLOW_CATALOG_QUERIES) {
          const payload = await fetchModelsQuery(query, signal);
          allProfiles.push(...parseSiliconFlowCatalogPayload(payload, kind));
        }
        return mergeSiliconFlowCatalogProfiles(allProfiles);
      },
    },
    describeModel(name: string) {
      return describeModelFromKnowledge(name);
    },
    async testConnection(signal: AbortSignal): Promise<void> {
      await fetchModelsQuery("type=text&sub_type=chat", signal);
    },
  };
}

export const siliconflowProvider: ProviderImplementation = {
  createInstance(ctx) {
    return createSiliconFlowInstance(ctx);
  },
  migrateLegacyConfig(input) {
    return migrateLegacySiliconFlowConfig(input);
  },
};

export function activate() {
  return {
    providers: {
      [SILICONFLOW_PROVIDER_ID]: siliconflowProvider,
    },
  };
}
