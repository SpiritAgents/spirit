import {
  classifyHttpStatus,
  ProviderContractError,
  type ModelProfile,
  type ProviderImplementation,
  type ProviderInstance,
  type ProviderInstanceContext,
} from "@spiritagent/provider";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";
import { createChatCompletionsPreset } from "@spiritagent/provider/presets/chat-completions";

import { migrateLegacyTencentTokenHubConfig, resolveTencentTokenHubBaseUrl } from "./migrate.js";

export const TENCENT_TOKENHUB_PROVIDER_ID = "tencent-tokenhub";

const SKIPPED_STATUSES = new Set(["pre-offline"]);

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function readOptionalString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function parseTencentTokenHubCatalogPayload(payload: unknown): ModelProfile[] {
  const data = asRecord(payload)?.data;
  if (!Array.isArray(data)) {
    return [];
  }

  const byId = new Map<string, ModelProfile>();
  for (const item of data) {
    const record = asRecord(item);
    if (!record) {
      continue;
    }
    const id = readOptionalString(record.id);
    if (!id || byId.has(id)) {
      continue;
    }
    const status = readOptionalString(record.status)?.toLowerCase();
    if (status && SKIPPED_STATUSES.has(status)) {
      continue;
    }

    const displayName = readOptionalString(record.name);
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

  const requireApiKey = async (): Promise<string> => {
    const key = (await ctx.credentials.get("apiKey"))?.trim();
    if (!key) {
      throw new ProviderContractError({
        kind: "auth",
        retryable: false,
        message: "Tencent TokenHub API key is not configured.",
      });
    }
    return key;
  };

  const preset = createChatCompletionsPreset(ctx, {
    name: "tencent-tokenhub",
    baseUrl,
    apiKey: requireApiKey,
  });

  async function fetchModelsPayload(signal: AbortSignal): Promise<unknown> {
    const apiKey = await requireApiKey();
    let response: Response;
    try {
      response = await ctx.fetch(`${baseUrl}/models`, {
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
          message: `Failed to reach Tencent TokenHub models endpoint: ${error instanceof Error ? error.message : String(error)}`,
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
        message:
          body.trim() || `Tencent TokenHub models request failed with HTTP ${response.status}.`,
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
  migrateLegacyConfig(input) {
    return migrateLegacyTencentTokenHubConfig(input);
  },
};

export function activate() {
  return {
    providers: {
      [TENCENT_TOKENHUB_PROVIDER_ID]: tencentTokenHubProvider,
    },
  };
}
