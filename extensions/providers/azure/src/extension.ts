import { createAzure } from "@ai-sdk/azure";

import {
  classifyHttpStatus,
  ProviderContractError,
  type JsonObject,
  type ProviderImplementation,
  type ProviderInstance,
  type ProviderInstanceContext,
} from "@spiritagent/provider";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";
import { createResponsesPreset } from "@spiritagent/provider/presets/responses";

import { azureApiBaseFromResourceName, validateAzureResourceName } from "./azure-resource.js";
import { migrateLegacyAzureConfig } from "./migrate.js";

export const AZURE_PROVIDER_ID = "azure";

export interface AzureProviderConfig {
  resourceName: string;
  baseUrl?: string;
}

export function readAzureProviderConfig(config: JsonObject): AzureProviderConfig {
  const rawResource = typeof config.resourceName === "string" ? config.resourceName : "";
  let resourceName: string;
  try {
    resourceName = validateAzureResourceName(rawResource);
  } catch (error) {
    throw new ProviderContractError(
      {
        kind: "invalid-request",
        retryable: false,
        message: error instanceof Error ? error.message : String(error),
      },
      { cause: error },
    );
  }

  const baseUrl =
    typeof config.baseUrl === "string" && config.baseUrl.trim().length > 0
      ? config.baseUrl.trim().replace(/\/+$/u, "")
      : undefined;

  return {
    resourceName,
    ...(baseUrl ? { baseUrl } : {}),
  };
}

function createAzureInstance(ctx: ProviderInstanceContext): ProviderInstance {
  const parsed = readAzureProviderConfig(ctx.config);
  const effectiveBaseUrl = parsed.baseUrl ?? azureApiBaseFromResourceName(parsed.resourceName);

  const requireApiKey = async (): Promise<string> => {
    const key = (await ctx.credentials.get("apiKey"))?.trim();
    if (!key) {
      throw new ProviderContractError({
        kind: "auth",
        retryable: false,
        message: "Azure API key is not configured.",
      });
    }
    return key;
  };

  const responses = createResponsesPreset(ctx, {
    baseUrl: effectiveBaseUrl,
    apiKey: requireApiKey,
    storedState: true,
    reasoningSummary: "auto",
    createModel: ({ modelName, apiKey, fetch }) => {
      const client = createAzure({
        ...(apiKey !== undefined ? { apiKey } : {}),
        ...(parsed.baseUrl ? { baseURL: parsed.baseUrl } : { resourceName: parsed.resourceName }),
        fetch,
      });
      return client.responses(modelName);
    },
  });

  return {
    chat: responses.chat,
    jsonSchema: responses.jsonSchema,
    describeModel(name: string) {
      return describeModelFromKnowledge(name);
    },
    async testConnection(signal: AbortSignal): Promise<void> {
      const apiKey = await requireApiKey();
      let response: Response;
      try {
        response = await ctx.fetch(`${effectiveBaseUrl}/models`, {
          method: "GET",
          headers: {
            Accept: "application/json",
            "api-key": apiKey,
          },
          signal,
        });
      } catch (error) {
        throw new ProviderContractError(
          {
            kind: signal.aborted ? "aborted" : "network",
            retryable: !signal.aborted,
            message: `Failed to reach Azure OpenAI endpoint: ${error instanceof Error ? error.message : String(error)}`,
          },
          { cause: error },
        );
      }

      if (response.ok || response.status === 404 || response.status === 405) {
        return;
      }
      const body = await response.text().catch(() => "");
      const { kind, retryable } = classifyHttpStatus(response.status);
      throw new ProviderContractError({
        kind,
        retryable,
        message: body.trim() || `Azure connection test failed with HTTP ${response.status}.`,
        detail: { status: response.status },
      });
    },
  };
}

export const azureProvider: ProviderImplementation = {
  createInstance(ctx) {
    return createAzureInstance(ctx);
  },
  migrateLegacyConfig(input) {
    return migrateLegacyAzureConfig(input);
  },
};

export function activate() {
  return {
    providers: {
      [AZURE_PROVIDER_ID]: azureProvider,
    },
  };
}
