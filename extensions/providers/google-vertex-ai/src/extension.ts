import { createVertex } from "@ai-sdk/google-vertex";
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

  async function resolveLanguageModel(modelName: string): Promise<LanguageModel> {
    let provider: ReturnType<typeof createVertex>;

    if (parsed.authMode === "express") {
      const apiKey = await requireCredential(
        ctx,
        "apiKey",
        "Google Vertex AI Express API key is not configured.",
      );
      provider = createVertex({
        apiKey,
        baseURL: parsed.baseUrl ?? DEFAULT_VERTEX_EXPRESS_BASE_URL,
        fetch: ctx.fetch,
      });
    } else if (!parsed.project) {
      throw new ProviderContractError({
        kind: "invalid-request",
        retryable: false,
        message: "Google Vertex AI requires a GCP project ID.",
      });
    } else if (parsed.authMode === "service-account") {
      const { clientEmail, privateKey } = await resolveServiceAccountCredentials(ctx);
      provider = createVertex({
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
    } else {
      provider = createVertex({
        project: parsed.project,
        location: parsed.location,
        ...(parsed.baseUrl ? { baseURL: parsed.baseUrl } : {}),
        fetch: ctx.fetch,
      });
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
