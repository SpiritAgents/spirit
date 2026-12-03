import { createAmazonBedrock } from "@ai-sdk/amazon-bedrock";
import { fromIni } from "@aws-sdk/credential-providers";
import type { LanguageModel } from "ai";

import {
  ProviderContractError,
  type JsonObject,
  type ProviderImplementation,
  type ProviderInstance,
  type ProviderInstanceContext,
} from "@spiritagent/provider";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";
import { createResponsesPreset } from "@spiritagent/provider/presets/responses";

import { generateBedrockJsonSchema, streamBedrockTurn } from "./bedrock-stream.js";
import { listBedrockFoundationModels } from "./catalog.js";
import { normalizeAwsRegion, type BedrockAuthMode } from "./endpoints.js";
import {
  bedrockMantleApiBaseFromRegion,
  createBedrockMantleTokenResolver,
  generateBedrockSigV4BearerToken,
  isBedrockMantleOpenAiModel,
  resolveBedrockMantleBaseUrl,
} from "./mantle.js";

export {
  bedrockMantleApiBaseFromRegion,
  generateBedrockSigV4BearerToken,
  isBedrockMantleOpenAiModel,
  resolveBedrockMantleBaseUrl,
};

export const AMAZON_BEDROCK_PROVIDER_ID = "amazon-bedrock";

export interface BedrockProviderConfig {
  authMode: BedrockAuthMode;
  awsRegion: string;
  awsProfile?: string;
  baseUrl?: string;
}

export function readBedrockProviderConfig(config: JsonObject): BedrockProviderConfig {
  const rawMode = config.authMode;
  const authMode: BedrockAuthMode =
    rawMode === "bearer" || rawMode === "profile" || rawMode === "iam" ? rawMode : "bearer";
  const awsRegion = normalizeAwsRegion(
    typeof config.awsRegion === "string" ? config.awsRegion : undefined,
  );
  const awsProfile =
    typeof config.awsProfile === "string" && config.awsProfile.trim().length > 0
      ? config.awsProfile.trim()
      : undefined;
  const baseUrl =
    typeof config.baseUrl === "string" && config.baseUrl.trim().length > 0
      ? config.baseUrl.trim().replace(/\/+$/u, "")
      : undefined;

  return {
    authMode,
    awsRegion,
    ...(awsProfile ? { awsProfile } : {}),
    ...(baseUrl ? { baseUrl } : {}),
  };
}

function createBedrockInstance(ctx: ProviderInstanceContext): ProviderInstance {
  const parsed = readBedrockProviderConfig(ctx.config);

  async function resolveLanguageModel(modelName: string): Promise<LanguageModel> {
    if (parsed.authMode === "bearer") {
      const bearerToken = (await ctx.credentials.get("bearerToken"))?.trim();
      if (!bearerToken) {
        throw new ProviderContractError({
          kind: "auth",
          retryable: false,
          message: "Amazon Bedrock Bearer token is not configured.",
        });
      }
      const provider = createAmazonBedrock({
        region: parsed.awsRegion,
        apiKey: bearerToken,
        ...(parsed.baseUrl ? { baseURL: parsed.baseUrl } : {}),
        fetch: ctx.fetch,
      });
      return provider(modelName);
    }

    if (parsed.authMode === "profile") {
      const credentialProvider = fromIni(parsed.awsProfile ? { profile: parsed.awsProfile } : {});
      const provider = createAmazonBedrock({
        region: parsed.awsRegion,
        credentialProvider,
        ...(parsed.baseUrl ? { baseURL: parsed.baseUrl } : {}),
        fetch: ctx.fetch,
      });
      return provider(modelName);
    }

    const [accessKeyId, secretAccessKey, sessionToken] = await Promise.all([
      ctx.credentials.get("accessKeyId"),
      ctx.credentials.get("secretAccessKey"),
      ctx.credentials.get("sessionToken"),
    ]);
    const trimmedKey = accessKeyId?.trim();
    const trimmedSecret = secretAccessKey?.trim();
    if (!trimmedKey || !trimmedSecret) {
      throw new ProviderContractError({
        kind: "auth",
        retryable: false,
        message: "Amazon Bedrock IAM authentication requires Access Key ID and Secret Access Key.",
      });
    }
    const provider = createAmazonBedrock({
      region: parsed.awsRegion,
      accessKeyId: trimmedKey,
      secretAccessKey: trimmedSecret,
      ...(sessionToken?.trim() ? { sessionToken: sessionToken.trim() } : {}),
      ...(parsed.baseUrl ? { baseURL: parsed.baseUrl } : {}),
      fetch: ctx.fetch,
    });
    return provider(modelName);
  }

  const mantleBaseUrl = resolveBedrockMantleBaseUrl(parsed.awsRegion, parsed.baseUrl);
  const mantleTokenResolver = createBedrockMantleTokenResolver(ctx, {
    authMode: parsed.authMode,
    awsRegion: parsed.awsRegion,
    ...(parsed.awsProfile ? { awsProfile: parsed.awsProfile } : {}),
  });
  const mantleResponses = createResponsesPreset(ctx, {
    baseUrl: mantleBaseUrl,
    apiKey: mantleTokenResolver,
    storedState: false,
    reasoningSummary: "auto",
  });

  async function listCatalog(signal: AbortSignal) {
    const [accessKeyId, secretAccessKey, sessionToken] =
      parsed.authMode === "iam"
        ? await Promise.all([
            ctx.credentials.get("accessKeyId"),
            ctx.credentials.get("secretAccessKey"),
            ctx.credentials.get("sessionToken"),
          ])
        : [undefined, undefined, undefined];

    return listBedrockFoundationModels({
      authMode: parsed.authMode,
      region: parsed.awsRegion,
      ...(accessKeyId ? { accessKeyId } : {}),
      ...(secretAccessKey ? { secretAccessKey } : {}),
      ...(sessionToken ? { sessionToken } : {}),
      ...(parsed.awsProfile ? { awsProfile: parsed.awsProfile } : {}),
      signal,
    });
  }

  return {
    chat: {
      async *streamTurn(request) {
        if (isBedrockMantleOpenAiModel(request.model.name)) {
          yield* mantleResponses.chat.streamTurn(request);
          return;
        }
        let model: LanguageModel;
        try {
          model = await resolveLanguageModel(request.model.name);
        } catch (error) {
          yield {
            type: "error",
            error:
              error instanceof ProviderContractError
                ? error.providerError
                : {
                    kind: "auth",
                    retryable: false,
                    message: error instanceof Error ? error.message : String(error),
                  },
          };
          return;
        }
        yield* streamBedrockTurn({ ctx, request, model });
      },
    },
    jsonSchema: {
      async generate(request) {
        if (isBedrockMantleOpenAiModel(request.model.name)) {
          return mantleResponses.jsonSchema.generate(request);
        }
        const model = await resolveLanguageModel(request.model.name);
        return generateBedrockJsonSchema({ ctx, request, model });
      },
    },
    catalog: {
      list(signal) {
        return listCatalog(signal);
      },
    },
    describeModel(name: string) {
      return describeModelFromKnowledge(name);
    },
    async testConnection(signal: AbortSignal): Promise<void> {
      if (parsed.authMode === "bearer") {
        const token = (await ctx.credentials.get("bearerToken"))?.trim();
        if (!token) {
          throw new ProviderContractError({
            kind: "auth",
            retryable: false,
            message: "Amazon Bedrock Bearer token is not configured.",
          });
        }
        return;
      }
      await listCatalog(signal);
    },
  };
}

export const amazonBedrockProvider: ProviderImplementation = {
  createInstance(ctx) {
    return createBedrockInstance(ctx);
  },
};

export function activate() {
  return {
    providers: {
      [AMAZON_BEDROCK_PROVIDER_ID]: amazonBedrockProvider,
    },
  };
}
