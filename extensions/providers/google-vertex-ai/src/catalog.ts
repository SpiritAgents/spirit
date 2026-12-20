import {
  ProviderContractError,
  type ModelCapability,
  type ModelProfile,
} from "@spiritagent/provider";
import {
  asRecord,
  fetchProviderJson,
  readCatalogArrayField,
  readNonEmptyString,
  readPositiveInteger,
} from "@spiritagent/provider/helpers";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";

import { evictVertexGoogleAuth, resolveCachedVertexAccessTokenWithAuth } from "./auth-cache.js";
import {
  normalizeVertexLocation,
  normalizeVertexProject,
  vertexPublisherModelsListUrl,
} from "./endpoints.js";

export interface ListVertexCatalogOptions {
  project: string;
  location: string;
  clientEmail?: string;
  privateKey?: string;
  baseUrl?: string;
  fetch: typeof globalThis.fetch;
  signal: AbortSignal;
  getAccessToken?: () => Promise<string>;
}

function vertexModelIdFromPublisherName(name: string): string | undefined {
  const trimmed = name.trim();
  const marker = "/models/";
  const index = trimmed.lastIndexOf(marker);
  if (index >= 0) {
    return readNonEmptyString(trimmed.slice(index + marker.length));
  }
  return readNonEmptyString(trimmed);
}

export function parseVertexCatalogPayload(body: unknown): ModelProfile[] {
  const publisherModels = readCatalogArrayField(
    body,
    "publisherModels",
    "Google Vertex AI catalog response",
    { allowOmittedWhenKeysIn: ["nextPageToken"] },
  );

  const seen = new Set<string>();
  const profiles: ModelProfile[] = [];
  for (const entry of publisherModels) {
    const record = asRecord(entry);
    if (!record) {
      continue;
    }
    const name = readNonEmptyString(record.name);
    if (!name) {
      continue;
    }

    const id = vertexModelIdFromPublisherName(name);
    if (!id || seen.has(id)) {
      continue;
    }
    seen.add(id);

    const displayName = readNonEmptyString(record.displayName);
    const description = readNonEmptyString(record.description);
    const contextLength = readPositiveInteger(record.inputTokenLimit);
    const outputLimit = readPositiveInteger(record.outputTokenLimit);

    const fallbackCaps: ModelCapability[] = ["languageModel"];
    const known = describeModelFromKnowledge(id, fallbackCaps);
    const mergedCapabilities = known
      ? [...new Set<ModelCapability>([...known.capabilities, ...fallbackCaps])]
      : fallbackCaps;

    profiles.push({
      ...(known ?? { name: id, capabilities: mergedCapabilities }),
      name: id,
      capabilities: mergedCapabilities,
      ...(displayName && !known?.displayName ? { displayName } : {}),
      ...(description ? { description } : {}),
      ...(contextLength !== undefined ? { contextLength } : {}),
      ...(outputLimit !== undefined ? { outputLimit } : {}),
    });
  }

  return profiles.sort((a, b) => a.name.localeCompare(b.name));
}

export async function listVertexPublisherModels(
  options: ListVertexCatalogOptions,
): Promise<ModelProfile[]> {
  const project = normalizeVertexProject(options.project);
  const location = normalizeVertexLocation(options.location);
  if (!project) {
    throw new ProviderContractError({
      kind: "invalid-request",
      retryable: false,
      message: "Listing Google Vertex models requires a GCP project ID.",
    });
  }
  if (!location) {
    throw new ProviderContractError({
      kind: "invalid-request",
      retryable: false,
      message: "Listing Google Vertex models requires a location (region).",
    });
  }

  const authInput = {
    project,
    ...(options.clientEmail ? { clientEmail: options.clientEmail } : {}),
    ...(options.privateKey ? { privateKey: options.privateKey } : {}),
  };
  const resolvedAuth = options.getAccessToken
    ? undefined
    : await resolveCachedVertexAccessTokenWithAuth(authInput);
  const accessToken = options.getAccessToken ? await options.getAccessToken() : resolvedAuth!.token;

  const allProfiles: ModelProfile[] = [];
  const seenTokens = new Set<string>();
  let pageToken: string | undefined;

  try {
    do {
      const url = vertexPublisherModelsListUrl(project, location, pageToken, options.baseUrl);
      const json = await fetchProviderJson({
        fetch: options.fetch,
        url,
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
        signal: options.signal,
        label: "Google Vertex models request",
      });
      allProfiles.push(...parseVertexCatalogPayload(json));

      const nextToken = readNonEmptyString(asRecord(json)?.nextPageToken);
      if (nextToken) {
        if (seenTokens.has(nextToken)) {
          throw new ProviderContractError({
            kind: "server",
            retryable: false,
            message: "Google Vertex AI model listing pagination token is repeated.",
          });
        }
        seenTokens.add(nextToken);
      }
      pageToken = nextToken;
    } while (pageToken);
  } catch (error) {
    if (resolvedAuth && error instanceof ProviderContractError && error.kind === "auth") {
      evictVertexGoogleAuth(resolvedAuth.cacheKey, resolvedAuth.auth);
    }
    throw error;
  }

  const seen = new Set<string>();
  return allProfiles
    .filter((entry) => {
      if (seen.has(entry.name)) {
        return false;
      }
      seen.add(entry.name);
      return true;
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}
