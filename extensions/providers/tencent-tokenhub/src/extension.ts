import type {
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
import { createChatCompletionsPreset } from "@spiritagent/provider/presets/chat-completions";

import { resolveTencentTokenHubBaseUrl } from "./endpoints.js";

export const TENCENT_TOKENHUB_PROVIDER_ID = "tencent-tokenhub";

const SKIPPED_STATUSES = new Set(["pre-offline"]);

export function parseTencentTokenHubCatalogPayload(payload: unknown): ModelProfile[] {
  const data = readCatalogArrayField(payload, "data", "Tencent TokenHub catalog response");

  const byId = new Map<string, ModelProfile>();
  for (const item of data) {
    const record = asRecord(item);
    if (!record) {
      continue;
    }
    const id = readNonEmptyString(record.id);
    if (!id || byId.has(id)) {
      continue;
    }
    const status = readNonEmptyString(record.status)?.toLowerCase();
    if (status && SKIPPED_STATUSES.has(status)) {
      continue;
    }

    const displayName = readNonEmptyString(record.name);
    const known = describeModelFromKnowledge(id, ["languageModel"]);
    byId.set(id, {
      ...(known ?? { name: id, capabilities: ["languageModel"] }),
      name: id,
      ...(displayName ? { displayName } : {}),
    });
  }

  return [...byId.values()];
}

function createTencentTokenHubInstance(ctx: ProviderInstanceContext): ProviderInstance {
  const baseUrl = resolveTencentTokenHubBaseUrl(ctx.config);

  const requireApiKey = (): Promise<string> =>
    requireCredential(ctx, "apiKey", "Tencent TokenHub API key is not configured.");

  const preset = createChatCompletionsPreset(ctx, {
    name: "tencent-tokenhub",
    baseUrl,
    apiKey: requireApiKey,
  });

  async function fetchModelsPayload(signal: AbortSignal): Promise<unknown> {
    const apiKey = await requireApiKey();
    return fetchProviderJson({
      fetch: ctx.fetch,
      url: `${baseUrl}/models`,
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
      signal,
      label: "Tencent TokenHub models request",
    });
  }

  return {
    chat: preset.chat,
    jsonSchema: preset.jsonSchema,
    catalog: {
      async list(signal) {
        const payload = await fetchModelsPayload(signal);
        return parseTencentTokenHubCatalogPayload(payload);
      },
    },
    describeModel(name: string) {
      return describeModelFromKnowledge(name);
    },
    async testConnection(signal: AbortSignal): Promise<void> {
      await fetchModelsPayload(signal);
    },
  };
}

export const tencentTokenHubProvider: ProviderImplementation = {
  createInstance(ctx) {
    return createTencentTokenHubInstance(ctx);
  },
};

export function activate() {
  return {
    providers: {
      [TENCENT_TOKENHUB_PROVIDER_ID]: tencentTokenHubProvider,
    },
  };
}
