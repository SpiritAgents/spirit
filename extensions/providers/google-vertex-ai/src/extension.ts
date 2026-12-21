import { createHash } from "node:crypto";
import { createVertex } from "@ai-sdk/google-vertex";
import type { LanguageModel } from "ai";
import type { GoogleAuth } from "google-auth-library";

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

import {
  buildVertexAuthCacheKey,
  evictVertexGoogleAuth,
  isVertexGoogleAuthActive,
  resolveCachedVertexAuthClient,
} from "./auth-cache.js";
import { listVertexPublisherModels } from "./catalog.js";
import {
  DEFAULT_VERTEX_EXPRESS_BASE_URL,
  DEFAULT_VERTEX_LOCATION,
  normalizeVertexLocation,
  normalizeVertexProject,
} from "./endpoints.js";
import { generateVertexJsonSchema, streamVertexTurn } from "./vertex-stream.js";

export const GOOGLE_VERTEX_AI_PROVIDER_ID = "google-vertex-ai";
export type VertexAuthMode = "service-account" | "adc" | "express";

export interface VertexProviderConfig {
  authMode: VertexAuthMode;
  project?: string;
  location: string;
  baseUrl?: string;
}

export function readVertexProviderConfig(config: JsonObject): VertexProviderConfig {
  const rawMode = config.authMode;
  const authMode: VertexAuthMode =
    rawMode === "adc" || rawMode === "express" || rawMode === "service-account"
      ? rawMode
      : "service-account";
  const rawProject = readNonEmptyString(config.project);
  const project = rawProject ? normalizeVertexProject(rawProject) : undefined;
  const rawLocation = readNonEmptyString(config.location);
  const location = rawLocation ? normalizeVertexLocation(rawLocation) : DEFAULT_VERTEX_LOCATION;
  const rawBaseUrl = readNonEmptyString(config.baseUrl);
  const baseUrl = rawBaseUrl ? stripTrailingSlashes(rawBaseUrl) : undefined;

  return {
    authMode,
    ...(project ? { project } : {}),
    location,
    ...(baseUrl ? { baseUrl } : {}),
  };
}

async function resolveServiceAccountCredentials(
  ctx: ProviderInstanceContext,
): Promise<{ clientEmail: string; privateKey: string }> {
  const [rawEmail, rawPrivateKey] = await Promise.all([
    ctx.credentials.get("clientEmail"),
    ctx.credentials.get("privateKey"),
  ]);

  const clientEmail = readNonEmptyString(rawEmail);
  const privateKey = readNonEmptyString(rawPrivateKey);

  if (!clientEmail || !privateKey) {
    throw new ProviderContractError({
      kind: "auth",
      retryable: false,
      message:
        "Google Vertex AI service account authentication requires clientEmail and privateKey.",
    });
  }

  return {
    clientEmail,
    privateKey: privateKey.replace(/\\n/gu, "\n"),
  };
}

function createVertexInstance(ctx: ProviderInstanceContext): ProviderInstance {
  const parsed = readVertexProviderConfig(ctx.config);
  let cachedProvider:
    | {
        fingerprint: string;
        authCacheKey?: string;
        auth?: GoogleAuth;
        provider: ReturnType<typeof createVertex>;
      }
    | undefined;

  const invalidateCachedProvider = (authCacheKey?: string, expectedAuth?: GoogleAuth) => {
    if (authCacheKey) {
      evictVertexGoogleAuth(authCacheKey, expectedAuth);
    }
    if (
      !authCacheKey ||
      (cachedProvider?.authCacheKey === authCacheKey &&
        (expectedAuth === undefined || cachedProvider.auth === expectedAuth))
    ) {
      cachedProvider = undefined;
    }
  };

  const wrapAuthWatchingFetch = (
    authCacheKey: string,
    auth: GoogleAuth,
  ): typeof globalThis.fetch => {
    return async (input, init) => {
      const response = await ctx.fetch(input, init);
      if (response.status === 401 || response.status === 403) {
        invalidateCachedProvider(authCacheKey, auth);
      }
      return response;
    };
  };

  async function resolveLanguageModel(modelName: string): Promise<LanguageModel> {
    let provider: ReturnType<typeof createVertex>;

    if (parsed.authMode === "express") {
      const apiKey = await requireCredential(
        ctx,
        "apiKey",
        "Google Vertex AI Express API key is not configured.",
      );
      const baseURL = parsed.baseUrl ?? DEFAULT_VERTEX_EXPRESS_BASE_URL;
      const fingerprint = `express\0${createHash("sha256").update(apiKey, "utf8").digest("hex")}\0${baseURL}`;
      if (cachedProvider?.fingerprint === fingerprint) {
        provider = cachedProvider.provider;
      } else {
        provider = createVertex({
          apiKey,
          baseURL,
          fetch: ctx.fetch,
        });
        cachedProvider = { fingerprint, provider };
      }
    } else if (!parsed.project) {
      throw new ProviderContractError({
        kind: "invalid-request",
        retryable: false,
        message: "Google Vertex AI requires a GCP project ID.",
      });
    } else if (parsed.authMode === "service-account") {
      const { clientEmail, privateKey } = await resolveServiceAccountCredentials(ctx);
      const authInput = {
        project: parsed.project,
        clientEmail,
        privateKey,
      };
      const authCacheKey = buildVertexAuthCacheKey(authInput);
      const fingerprint = `sa\0${authCacheKey}\0${parsed.location}\0${parsed.baseUrl ?? ""}`;
      if (
        cachedProvider?.fingerprint === fingerprint &&
        cachedProvider.auth !== undefined &&
        isVertexGoogleAuthActive(authCacheKey, cachedProvider.auth)
      ) {
        provider = cachedProvider.provider;
      } else {
        const { auth, client: authClient } = await resolveCachedVertexAuthClient(authInput);
        provider = createVertex({
          project: parsed.project,
          location: parsed.location,
          ...(parsed.baseUrl ? { baseURL: parsed.baseUrl } : {}),
          googleAuthOptions: {
            // Reuse the shared cached AuthClient so GoogleAuth does not re-sign JWTs or
            // re-exchange OAuth tokens on every turn or across stream/catalog calls.
            authClient: authClient as never,
          },
          fetch: wrapAuthWatchingFetch(authCacheKey, auth),
        });
        cachedProvider = { fingerprint, authCacheKey, auth, provider };
      }
    } else {
      const authInput = { project: parsed.project };
      const authCacheKey = buildVertexAuthCacheKey(authInput);
      const fingerprint = `adc\0${authCacheKey}\0${parsed.location}\0${parsed.baseUrl ?? ""}`;
      if (
        cachedProvider?.fingerprint === fingerprint &&
        cachedProvider.auth !== undefined &&
        isVertexGoogleAuthActive(authCacheKey, cachedProvider.auth)
      ) {
        provider = cachedProvider.provider;
      } else {
        const { auth, client: authClient } = await resolveCachedVertexAuthClient(authInput);
        provider = createVertex({
          project: parsed.project,
          location: parsed.location,
          ...(parsed.baseUrl ? { baseURL: parsed.baseUrl } : {}),
          googleAuthOptions: {
            authClient: authClient as never,
          },
          fetch: wrapAuthWatchingFetch(authCacheKey, auth),
        });
        cachedProvider = { fingerprint, authCacheKey, auth, provider };
      }
    }

    // @ai-sdk/google-vertex@5.0.144 bundles @ai-sdk/provider@4.0.39 (adding `"interrupted"` to
    // LanguageModelV4 finishReason.unified), while ai@7.0.137 resolves @ai-sdk/provider@4.0.26.
    return provider(modelName) as unknown as LanguageModel;
  }

  async function listCatalog(signal: AbortSignal) {
    if (parsed.authMode === "express") {
      throw new ProviderContractError({
        kind: "invalid-request",
        retryable: false,
        message:
          "Google Vertex Express API Key mode cannot list models automatically; enter the model ID manually.",
      });
    }

    if (!parsed.project) {
      throw new ProviderContractError({
        kind: "invalid-request",
        retryable: false,
        message: "Listing Google Vertex models requires a GCP project ID.",
      });
    }

    const sa =
      parsed.authMode === "service-account"
        ? await resolveServiceAccountCredentials(ctx)
        : undefined;

    try {
      return await listVertexPublisherModels({
        project: parsed.project,
        location: parsed.location,
        ...(sa ? { clientEmail: sa.clientEmail, privateKey: sa.privateKey } : {}),
        ...(parsed.baseUrl ? { baseUrl: parsed.baseUrl } : {}),
        fetch: ctx.fetch,
        signal,
      });
    } catch (error) {
      if (error instanceof ProviderContractError && error.kind === "auth") {
        const authCacheKey = buildVertexAuthCacheKey({
          project: parsed.project,
          ...(sa ? { clientEmail: sa.clientEmail, privateKey: sa.privateKey } : {}),
        });
        if (
          cachedProvider?.authCacheKey === authCacheKey &&
          (cachedProvider.auth === undefined ||
            !isVertexGoogleAuthActive(authCacheKey, cachedProvider.auth))
        ) {
          cachedProvider = undefined;
        }
      }
      throw error;
    }
  }

  return {
    chat: {
      async *streamTurn(request) {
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
        const authKeyBeforeTurn = cachedProvider?.authCacheKey;
        const authBeforeTurn = cachedProvider?.auth;
        for await (const event of streamVertexTurn({ ctx, request, model })) {
          if (event.type === "error" && event.error.kind === "auth" && authKeyBeforeTurn) {
            invalidateCachedProvider(authKeyBeforeTurn, authBeforeTurn);
          }
          yield event;
        }
      },
    },
    jsonSchema: {
      async generate(request) {
        const model = await resolveLanguageModel(request.model.name);
        const authKeyBeforeCall = cachedProvider?.authCacheKey;
        const authBeforeCall = cachedProvider?.auth;
        try {
          return await generateVertexJsonSchema({ ctx, request, model });
        } catch (error) {
          if (
            authKeyBeforeCall &&
            error instanceof ProviderContractError &&
            error.kind === "auth"
          ) {
            invalidateCachedProvider(authKeyBeforeCall, authBeforeCall);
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
      if (parsed.authMode === "express") {
        await requireCredential(
          ctx,
          "apiKey",
          "Google Vertex AI Express API key is not configured.",
        );
        return;
      }
      await listCatalog(signal);
    },
  };
}

export const googleVertexAiProvider: ProviderImplementation = {
  createInstance(ctx) {
    return createVertexInstance(ctx);
  },
};

export function activate() {
  return {
    providers: {
      [GOOGLE_VERTEX_AI_PROVIDER_ID]: googleVertexAiProvider,
    },
  };
}
