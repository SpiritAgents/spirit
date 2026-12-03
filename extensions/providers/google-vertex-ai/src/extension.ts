import { createVertex } from "@ai-sdk/google-vertex";
import type { LanguageModel } from "ai";

import {
  ProviderContractError,
  type JsonObject,
  type ProviderImplementation,
  type ProviderInstance,
  type ProviderInstanceContext,
} from "@spiritagent/provider";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";

import { listVertexPublisherModels, parseVertexCatalogPayload } from "./catalog.js";
import {
  DEFAULT_VERTEX_EXPRESS_BASE_URL,
  DEFAULT_VERTEX_LOCATION,
  normalizeVertexLocation,
  normalizeVertexProject,
} from "./endpoints.js";
import { migrateLegacyVertexConfig, type VertexAuthMode } from "./migrate.js";
import { generateVertexJsonSchema, streamVertexTurn } from "./vertex-stream.js";

export const GOOGLE_VERTEX_AI_PROVIDER_ID = "google-vertex-ai";

export { parseVertexCatalogPayload };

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
  const project =
    typeof config.project === "string" && config.project.trim().length > 0
      ? normalizeVertexProject(config.project)
      : undefined;
  const rawLocation =
    typeof config.location === "string" && config.location.trim().length > 0
      ? normalizeVertexLocation(config.location)
      : DEFAULT_VERTEX_LOCATION;
  const baseUrl =
    typeof config.baseUrl === "string" && config.baseUrl.trim().length > 0
      ? config.baseUrl.trim().replace(/\/+$/u, "")
      : undefined;

  return {
    authMode,
    ...(project ? { project } : {}),
    location: rawLocation,
    ...(baseUrl ? { baseUrl } : {}),
  };
}

async function resolveServiceAccountCredentials(
  ctx: ProviderInstanceContext,
): Promise<{ clientEmail: string; privateKey: string }> {
  const [rawEmail, rawPrivateKey, rawJson] = await Promise.all([
    ctx.credentials.get("clientEmail"),
    ctx.credentials.get("privateKey"),
    ctx.credentials.get("serviceAccountJson"),
  ]);

  let clientEmail = rawEmail?.trim();
  let privateKey = rawPrivateKey?.trim();

  if ((!clientEmail || !privateKey) && rawJson?.trim()) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawJson.trim());
    } catch (error) {
      throw new ProviderContractError(
        {
          kind: "auth",
          retryable: false,
          message: "Google Vertex AI service account JSON is not valid JSON.",
        },
        { cause: error },
      );
    }
    if (typeof parsed === "object" && parsed !== null) {
      const rec = parsed as Record<string, unknown>;
      if (!clientEmail && typeof rec.client_email === "string") {
        clientEmail = rec.client_email.trim();
      }
      if (!privateKey && typeof rec.private_key === "string") {
        privateKey = rec.private_key.trim();
      }
    }
  }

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

  async function resolveLanguageModel(modelName: string): Promise<LanguageModel> {
    if (parsed.authMode === "express") {
      const apiKey = (await ctx.credentials.get("apiKey"))?.trim();
      if (!apiKey) {
        throw new ProviderContractError({
          kind: "auth",
          retryable: false,
          message: "Google Vertex AI Express API key is not configured.",
        });
      }
      const provider = createVertex({
        apiKey,
        baseURL: parsed.baseUrl ?? DEFAULT_VERTEX_EXPRESS_BASE_URL,
        fetch: ctx.fetch,
      });
      // @ai-sdk/google-vertex 5.0.144 bundles a newer @ai-sdk/provider LanguageModelV4 finishReason union than ai@7.0.137.
      return provider(modelName) as unknown as LanguageModel;
    }

    if (!parsed.project) {
      throw new ProviderContractError({
        kind: "invalid-request",
        retryable: false,
        message: "Google Vertex AI requires a GCP project ID.",
      });
    }

    if (parsed.authMode === "service-account") {
      const { clientEmail, privateKey } = await resolveServiceAccountCredentials(ctx);
      const provider = createVertex({
        project: parsed.project,
        location: parsed.location,
        ...(parsed.baseUrl ? { baseURL: parsed.baseUrl } : {}),
        googleAuthOptions: {
          credentials: {
            client_email: clientEmail,
            private_key: privateKey,
          },
        },
        fetch: ctx.fetch,
      });
      return provider(modelName) as unknown as LanguageModel;
    }

    const provider = createVertex({
      project: parsed.project,
      location: parsed.location,
      ...(parsed.baseUrl ? { baseURL: parsed.baseUrl } : {}),
      fetch: ctx.fetch,
    });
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

    return listVertexPublisherModels({
      project: parsed.project,
      location: parsed.location,
      ...(sa ? { clientEmail: sa.clientEmail, privateKey: sa.privateKey } : {}),
      ...(parsed.baseUrl ? { baseUrl: parsed.baseUrl } : {}),
      fetch: ctx.fetch,
      signal,
    });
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
        yield* streamVertexTurn({ ctx, request, model });
      },
    },
    jsonSchema: {
      async generate(request) {
        const model = await resolveLanguageModel(request.model.name);
        return generateVertexJsonSchema({ ctx, request, model });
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
        const apiKey = (await ctx.credentials.get("apiKey"))?.trim();
        if (!apiKey) {
          throw new ProviderContractError({
            kind: "auth",
            retryable: false,
            message: "Google Vertex AI Express API key is not configured.",
          });
        }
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
  migrateLegacyConfig(input) {
    return migrateLegacyVertexConfig(input);
  },
};

export function activate() {
  return {
    providers: {
      [GOOGLE_VERTEX_AI_PROVIDER_ID]: googleVertexAiProvider,
    },
  };
}
