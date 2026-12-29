import { bindImageGeneration } from "@spiritagent/image-generate/provider";
import { createOpenAI } from "@ai-sdk/openai";
import type { ToolSet } from "ai";

import {
  ProviderContractError,
  type ModelCapability,
  type ModelProfile,
  type ProviderImplementation,
  type ProviderInstance,
  type ProviderInstanceContext,
} from "@spiritagent/provider";
import {
  asRecord,
  fetchProviderJson,
  readBoolean,
  readCatalogArrayField,
  readNonEmptyString,
  requireCredential,
} from "@spiritagent/provider/helpers";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";
import {
  createResponsesPreset,
  includeResponsesToolDefinitions,
} from "@spiritagent/provider/presets/responses";

import { resolveMetaBaseUrl } from "./endpoints.js";
import { createMetaResponsesFileIdFetch, rewriteMetaResponsesAssets } from "./file-upload.js";
import { createMetaImageGeneration } from "./image-generation.js";

export const META_PROVIDER_ID = "meta";

const META_MUSE_SPARK_VERSIONS = new Set(["1.1", "1.2", "1.3"]);
const META_MUSE_CONTRIBUTOR_VERSIONS = new Set(["1.2", "1.3"]);

function describeMetaMuseLanguageModel(id: string): ModelProfile | undefined {
  const contributor = id.endsWith("-contributor");
  const baseId = contributor ? id.slice(0, -"-contributor".length) : id;
  const wonder = baseId === "muse-wonder-1.0";
  const ember = !contributor && baseId === "muse-ember-1.0";
  const sparkMatch = /^muse-spark-(\d+\.\d+)$/u.exec(baseId);
  const sparkVersion = sparkMatch?.[1];
  if (
    !wonder &&
    !ember &&
    (sparkVersion === undefined ||
      !META_MUSE_SPARK_VERSIONS.has(sparkVersion) ||
      (contributor && !META_MUSE_CONTRIBUTOR_VERSIONS.has(sparkVersion)))
  ) {
    return undefined;
  }

  const family = wonder ? "Muse Wonder" : ember ? "Muse Ember" : "Muse Spark";
  const version = wonder || ember ? "1.0" : sparkVersion!;
  const capabilities: ModelCapability[] = ["languageModel", "image", "audio", "video"];
  const known = describeModelFromKnowledge(id, capabilities);
  const mergedCapabilities = known
    ? [...new Set<ModelCapability>([...known.capabilities, ...capabilities])]
    : capabilities;

  return {
    ...(known ?? { name: id, capabilities: mergedCapabilities }),
    name: id,
    displayName: `${family} ${version}${contributor ? " Contributor" : ""}`,
    description: wonder
      ? "Meta's flagship Muse model for complex reasoning and multimodal understanding."
      : ember
        ? "A high-efficiency Muse model for reasoning and multimodal understanding."
        : "A fast Muse model for general reasoning and multimodal understanding.",
    capabilities: mergedCapabilities,
    contextLength: 1_048_576,
    dataPolicy: contributor ? "contributor" : "standard",
    ...(sparkVersion === "1.3" ? { audioInputSupport: "partial" as const } : {}),
  };
}

/**
 * Meta's Models API is sparse; recognized Muse IDs are enriched while unrelated ASR and
 * segmentation models stay out of Spirit's model selectors.
 */
export function parseMetaCatalogPayload(payload: unknown): ModelProfile[] {
  const raw = readCatalogArrayField(payload, "data", "Meta AI catalog response");

  const seen = new Set<string>();
  const profiles: ModelProfile[] = [];
  for (const item of raw) {
    const id = readNonEmptyString(asRecord(item)?.id);
    if (!id || seen.has(id)) {
      continue;
    }
    seen.add(id);

    if (id === "muse-image-1.0") {
      profiles.push({
        name: id,
        displayName: "Muse Image 1.0",
        capabilities: ["image", "imageGeneration"],
      });
      continue;
    }

    const languageModel = describeMetaMuseLanguageModel(id);
    if (languageModel) {
      profiles.push(languageModel);
    }
  }
  return profiles;
}

function createMetaInstance(ctx: ProviderInstanceContext): ProviderInstance {
  const baseUrl = resolveMetaBaseUrl(ctx.config);
  const webSearchEnabled = readBoolean(ctx.config.webSearchEnabled) ?? true;
  const uploadCache = new Map<string, string>();

  const requireApiKey = (): Promise<string> =>
    requireCredential(ctx, "apiKey", "Meta AI API key is not configured.");

  const openaiToolClient = createOpenAI({
    baseURL: baseUrl,
    apiKey: "placeholder",
    fetch: ctx.fetch,
  });

  const responsesFetch = createMetaResponsesFileIdFetch(ctx.fetch);

  const facets = createResponsesPreset(ctx, {
    baseUrl,
    apiKey: requireApiKey,
    fetch: responsesFetch,
    storedState: false,
    reasoningSummary: "auto",
    forceReasoning: true,
    buildProviderOptions: () => ({
      openai: {
        forceReasoning: true,
        passThroughUnsupportedFiles: true,
      },
    }),
    buildExtraTools: (request): ToolSet | undefined => {
      if (!webSearchEnabled || !includeResponsesToolDefinitions(request.purpose)) {
        return undefined;
      }
      return {
        web_search: openaiToolClient.tools.webSearch(),
      };
    },
  });

  const imageGeneration = createMetaImageGeneration(ctx, {
    baseUrl,
    apiKey: requireApiKey,
  });

  async function fetchModelsPayload(signal: AbortSignal): Promise<unknown> {
    const apiKey = await requireApiKey();
    return fetchProviderJson({
      fetch: ctx.fetch,
      url: `${baseUrl}/models`,
      headers: { Authorization: `Bearer ${apiKey}` },
      signal,
      label: "Meta AI models request",
    });
  }

  return {
    chat: {
      async *streamTurn(request) {
        const needsUpload = request.messages.some(
          (msg) =>
            msg.role === "user" &&
            msg.content.some(
              (part) =>
                (part.type === "file" || part.type === "video" || part.type === "audio") &&
                part.asset,
            ),
        );
        if (!needsUpload) {
          yield* facets.chat.streamTurn(request);
          return;
        }
        try {
          const apiKey = await requireApiKey();
          const rewrittenMessages = await rewriteMetaResponsesAssets(request.messages, {
            baseUrl,
            apiKey,
            fetch: ctx.fetch,
            assets: ctx.assets,
            signal: request.signal,
            cache: uploadCache,
          });
          yield* facets.chat.streamTurn({
            ...request,
            messages: rewrittenMessages,
          });
        } catch (error) {
          const providerError =
            error instanceof ProviderContractError
              ? error.providerError
              : {
                  kind: "unknown" as const,
                  retryable: false,
                  message: error instanceof Error ? error.message : String(error),
                };
          yield { type: "error", error: providerError };
        }
      },
    },
    jsonSchema: facets.jsonSchema,
    modelCapabilities: {
      imageGeneration: bindImageGeneration(imageGeneration),
    },
    catalog: {
      async list(signal) {
        const payload = await fetchModelsPayload(signal);
        return parseMetaCatalogPayload(payload);
      },
    },
    describeModel(name: string) {
      return describeMetaMuseLanguageModel(name) ?? describeModelFromKnowledge(name);
    },
    async testConnection(signal: AbortSignal): Promise<void> {
      await fetchModelsPayload(signal);
    },
  };
}

export const metaProvider: ProviderImplementation = {
  createInstance(ctx) {
    return createMetaInstance(ctx);
  },
};

export function activate() {
  return {
    providers: {
      [META_PROVIDER_ID]: metaProvider,
    },
  };
}
