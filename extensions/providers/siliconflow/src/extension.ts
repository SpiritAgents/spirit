import { bindImageGeneration } from "@spiritagent/image-generate/provider";
import { bindVideoGeneration } from "@spiritagent/video-generate/provider";
import type {
  ModelCapability,
  ModelProfile,
  ProviderImplementation,
  ProviderInstance,
  ProviderInstanceContext,
} from "@spiritagent/provider";
import {
  asRecord,
  fetchProviderJson,
  readCatalogArrayField,
  readNonEmptyString,
  requireCredential,
} from "@spiritagent/provider/helpers";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";
import { createMessagesPreset } from "@spiritagent/provider/presets/messages";
import { createChatCompletionsPreset } from "@spiritagent/provider/presets/chat-completions";

import { normalizeSiliconFlowProtocol, resolveSiliconFlowBaseUrl } from "./endpoints.js";
import {
  createSiliconFlowImageCapability,
  createSiliconFlowVideoCapability,
  type VideoPollTiming,
} from "./media.js";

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
  const raw = readCatalogArrayField(payload, "data", "SiliconFlow catalog response");

  const seen = new Set<string>();
  const profiles: ModelProfile[] = [];
  for (const item of raw) {
    const id = readNonEmptyString(asRecord(item)?.id);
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

  const requireApiKey = (): Promise<string> =>
    requireCredential(ctx, "apiKey", "SiliconFlow API key is not configured.");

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
    return fetchProviderJson({
      fetch: ctx.fetch,
      url: `${baseUrl}/models?${query}`,
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
      signal,
      label: "SiliconFlow models request",
    });
  }

  return {
    chat: facets.chat,
    jsonSchema: facets.jsonSchema,
    modelCapabilities: {
      imageGeneration: bindImageGeneration(imageGeneration),
      videoGeneration: bindVideoGeneration(videoGeneration),
    },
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
};

export function activate() {
  return {
    providers: {
      [SILICONFLOW_PROVIDER_ID]: siliconflowProvider,
    },
  };
}
