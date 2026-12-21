import { createHash } from "node:crypto";
import { createAmazonBedrock } from "@ai-sdk/amazon-bedrock";
import type { LanguageModel } from "ai";

import {
  ProviderContractError,
  type JsonObject,
  type ProviderImplementation,
  type ProviderInstance,
  type ProviderInstanceContext,
} from "@spiritagent/provider";
import {
  readNonEmptyString,
  requireCredential,
  stripTrailingSlashes,
} from "@spiritagent/provider/helpers";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";
import { createResponsesPreset } from "@spiritagent/provider/presets/responses";

import { createCachedIniCredentialProvider } from "./auth-cache.js";
import { generateBedrockJsonSchema, streamBedrockTurn } from "./bedrock-stream.js";
import { listBedrockFoundationModels } from "./catalog.js";
import { normalizeAwsRegion, type BedrockAuthMode } from "./endpoints.js";
import {
  createBedrockMantleTokenResolver,
  isBedrockMantleOpenAiModel,
  resolveBedrockMantleBaseUrl,
} from "./mantle.js";

export { isBedrockMantleOpenAiModel, resolveBedrockMantleBaseUrl };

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
    rawMode === "bearer" || rawMode === "profile" || rawMode === "iam" ? rawMode : "iam";
  const awsRegion = normalizeAwsRegion(readNonEmptyString(config.awsRegion));
  const awsProfile = readNonEmptyString(config.awsProfile);
  const rawBaseUrl = readNonEmptyString(config.baseUrl);
  const baseUrl = rawBaseUrl ? stripTrailingSlashes(rawBaseUrl) : undefined;

  return {
    authMode,
    awsRegion,
    ...(awsProfile ? { awsProfile } : {}),
    ...(baseUrl ? { baseUrl } : {}),
  };
}

function hashBedrockFingerprint(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function createBedrockInstance(ctx: ProviderInstanceContext): ProviderInstance {
  const parsed = readBedrockProviderConfig(ctx.config);
  const cachedIniProvider =
    parsed.authMode === "profile"
      ? createCachedIniCredentialProvider(parsed.awsProfile)
      : undefined;

  let cachedBedrockProvider:
    | {
        fingerprint: string;
        provider: ReturnType<typeof createAmazonBedrock>;
      }
    | undefined;

  const mantleBaseUrl = resolveBedrockMantleBaseUrl(parsed.awsRegion, parsed.baseUrl);
  const mantleTokenResolver = createBedrockMantleTokenResolver(ctx, {
    authMode: parsed.authMode,
    awsRegion: parsed.awsRegion,
    ...(parsed.awsProfile ? { awsProfile: parsed.awsProfile } : {}),
    ...(cachedIniProvider ? { profileCredentialProvider: cachedIniProvider.getCredentials } : {}),
  });

  const invalidateBedrockAuth = () => {
    cachedIniProvider?.invalidate();
    cachedBedrockProvider = undefined;
    mantleTokenResolver.invalidate();
  };

  const bedrockFetch: typeof globalThis.fetch = async (input, init) => {
    const response = await ctx.fetch(input, init);
    if (response.status === 401 || response.status === 403) {
      invalidateBedrockAuth();
    }
    return response;
  };

  async function resolveLanguageModel(modelName: string): Promise<LanguageModel> {
    if (parsed.authMode === "bearer") {
      const bearerToken = await requireCredential(
        ctx,
        "bearerToken",
        "Amazon Bedrock Bearer token is not configured.",
      );
      const fingerprint = `bearer\0${hashBedrockFingerprint(bearerToken)}`;
      if (cachedBedrockProvider?.fingerprint !== fingerprint) {
        cachedBedrockProvider = {
          fingerprint,
          provider: createAmazonBedrock({
            region: parsed.awsRegion,
            apiKey: bearerToken,
            ...(parsed.baseUrl ? { baseURL: parsed.baseUrl } : {}),
            fetch: bedrockFetch,
          }),
        };
      }
      return cachedBedrockProvider.provider(modelName);
    }

    if (parsed.authMode === "profile") {
      const fingerprint = `profile\0${parsed.awsRegion}\0${parsed.awsProfile ?? ""}\0${parsed.baseUrl ?? ""}`;
      if (cachedBedrockProvider?.fingerprint !== fingerprint) {
        cachedBedrockProvider = {
          fingerprint,
          provider: createAmazonBedrock({
            region: parsed.awsRegion,
            credentialProvider: cachedIniProvider!.getCredentials,
            ...(parsed.baseUrl ? { baseURL: parsed.baseUrl } : {}),
            fetch: bedrockFetch,
          }),
        };
      }
      return cachedBedrockProvider.provider(modelName);
    }

    const [accessKeyId, secretAccessKey, sessionToken] = await Promise.all([
      ctx.credentials.get("accessKeyId"),
      ctx.credentials.get("secretAccessKey"),
      ctx.credentials.get("sessionToken"),
    ]);
    const trimmedKey = readNonEmptyString(accessKeyId);
    const trimmedSecret = readNonEmptyString(secretAccessKey);
    const trimmedSession = readNonEmptyString(sessionToken);
    if (!trimmedKey || !trimmedSecret) {
      throw new ProviderContractError({
        kind: "auth",
        retryable: false,
        message: "Amazon Bedrock IAM authentication requires Access Key ID and Secret Access Key.",
      });
    }
    const fingerprint = `iam\0${hashBedrockFingerprint(`${trimmedKey}\0${trimmedSecret}\0${trimmedSession ?? ""}`)}`;
    if (cachedBedrockProvider?.fingerprint !== fingerprint) {
      cachedBedrockProvider = {
        fingerprint,
        provider: createAmazonBedrock({
          region: parsed.awsRegion,
          accessKeyId: trimmedKey,
          secretAccessKey: trimmedSecret,
          ...(trimmedSession ? { sessionToken: trimmedSession } : {}),
          ...(parsed.baseUrl ? { baseURL: parsed.baseUrl } : {}),
          fetch: bedrockFetch,
        }),
      };
    }
    return cachedBedrockProvider.provider(modelName);
  }

  const mantleResponses = createResponsesPreset(ctx, {
    baseUrl: mantleBaseUrl,
    apiKey: mantleTokenResolver,
    fetch: bedrockFetch,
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

    try {
      return await listBedrockFoundationModels({
        authMode: parsed.authMode,
        region: parsed.awsRegion,
        ...(accessKeyId ? { accessKeyId } : {}),
        ...(secretAccessKey ? { secretAccessKey } : {}),
        ...(sessionToken ? { sessionToken } : {}),
        ...(parsed.awsProfile ? { awsProfile: parsed.awsProfile } : {}),
        ...(cachedIniProvider ? { credentialProvider: cachedIniProvider.getCredentials } : {}),
        signal,
      });
    } catch (error) {
      if (error instanceof ProviderContractError && error.kind === "auth") {
        invalidateBedrockAuth();
      }
      throw error;
    }
  }

  return {
    chat: {
      async *streamTurn(request) {
        if (isBedrockMantleOpenAiModel(request.model.name)) {
          for await (const event of mantleResponses.chat.streamTurn(request)) {
            if (event.type === "error" && event.error.kind === "auth") {
              invalidateBedrockAuth();
            }
            yield event;
          }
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
        for await (const event of streamBedrockTurn({ ctx, request, model })) {
          if (event.type === "error" && event.error.kind === "auth") {
            invalidateBedrockAuth();
          }
          yield event;
        }
      },
    },
    jsonSchema: {
      async generate(request) {
        if (isBedrockMantleOpenAiModel(request.model.name)) {
          try {
            return await mantleResponses.jsonSchema.generate(request);
          } catch (error) {
            if (error instanceof ProviderContractError && error.kind === "auth") {
              invalidateBedrockAuth();
            }
            throw error;
          }
        }
        const model = await resolveLanguageModel(request.model.name);
        try {
          return await generateBedrockJsonSchema({ ctx, request, model });
        } catch (error) {
          if (error instanceof ProviderContractError && error.kind === "auth") {
            invalidateBedrockAuth();
          }
          throw error;
        }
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
        await requireCredential(
          ctx,
          "bearerToken",
          "Amazon Bedrock Bearer token is not configured.",
        );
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
