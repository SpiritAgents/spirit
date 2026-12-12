import { GoogleAuth } from "google-auth-library";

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

/** Parses a Vertex `publisherModels` list response and enriches entries with model knowledge. */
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

async function resolveVertexAccessToken(options: {
  clientEmail?: string;
  privateKey?: string;
}): Promise<string> {
  const clientEmail = options.clientEmail?.trim();
  const privateKey = options.privateKey?.trim();
  try {
    const auth = new GoogleAuth({
      scopes: ["https://www.googleapis.com/auth/cloud-platform"],
      ...(clientEmail && privateKey
        ? {
            credentials: {
              client_email: clientEmail,
              private_key: privateKey.replace(/\\n/gu, "\n"),
            },
          }
        : {}),
    });
    const client = await auth.getClient();
    const tokenResponse = await client.getAccessToken();
    const token = tokenResponse?.token?.trim();
    if (!token) {
      throw new ProviderContractError({
        kind: "auth",
        retryable: false,
        message:
          "Could not obtain a Google Vertex access token. Check ADC or service account credentials.",
      });
    }
    return token;
  } catch (error) {
    if (error instanceof ProviderContractError) {
      throw error;
    }
    throw new ProviderContractError(
      {
        kind: "auth",
        retryable: false,
        message: `Google Vertex authentication failed: ${error instanceof Error ? error.message : String(error)}`,
      },
      { cause: error },
    );
  }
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

  const accessToken = options.getAccessToken
    ? await options.getAccessToken()
    : await resolveVertexAccessToken({
        ...(options.clientEmail ? { clientEmail: options.clientEmail } : {}),
        ...(options.privateKey ? { privateKey: options.privateKey } : {}),
      });

  const allProfiles: ModelProfile[] = [];
  const seenTokens = new Set<string>();
  let pageToken: string | undefined;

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
