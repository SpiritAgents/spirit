import { GoogleAuth } from "google-auth-library";

import {
  classifyHttpStatus,
  ProviderContractError,
  type ModelCapability,
  type ModelProfile,
} from "@spiritagent/provider";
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

function readOptionalTrimmedString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function vertexModelIdFromPublisherName(name: string): string | undefined {
  const trimmed = name.trim();
  const marker = "/models/";
  const index = trimmed.lastIndexOf(marker);
  if (index >= 0) {
    const id = trimmed.slice(index + marker.length).trim();
    return id.length > 0 ? id : undefined;
  }
  return trimmed.length > 0 ? trimmed : undefined;
}

/** Parses a Vertex `publisherModels` list response and enriches entries with model knowledge. */
export function parseVertexCatalogPayload(body: unknown): ModelProfile[] {
  if (typeof body !== "object" || body === null) {
    return [];
  }

  const publisherModels = (body as { publisherModels?: unknown }).publisherModels;
  if (!Array.isArray(publisherModels)) {
    return [];
  }

  const seen = new Set<string>();
  const profiles: ModelProfile[] = [];
  for (const entry of publisherModels) {
    if (typeof entry !== "object" || entry === null) {
      continue;
    }
    const record = entry as Record<string, unknown>;
    const name = readOptionalTrimmedString(record.name);
    if (!name) {
      continue;
    }

    const id = vertexModelIdFromPublisherName(name);
    if (!id || seen.has(id)) {
      continue;
    }
    seen.add(id);

    const displayName = readOptionalTrimmedString(record.displayName);
    const description = readOptionalTrimmedString(record.description);
    const contextLength =
      typeof record.inputTokenLimit === "number" &&
      Number.isFinite(record.inputTokenLimit) &&
      record.inputTokenLimit > 0
        ? Math.floor(record.inputTokenLimit)
        : undefined;
    const outputLimit =
      typeof record.outputTokenLimit === "number" &&
      Number.isFinite(record.outputTokenLimit) &&
      record.outputTokenLimit > 0
        ? Math.floor(record.outputTokenLimit)
        : undefined;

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

async function fetchVertexModelsPage(
  url: string,
  accessToken: string,
  fetchFn: typeof globalThis.fetch,
  signal: AbortSignal,
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetchFn(url, {
      method: "GET",
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${accessToken}`,
      },
      signal,
    });
  } catch (error) {
    throw new ProviderContractError(
      {
        kind: signal.aborted ? "aborted" : "network",
        retryable: !signal.aborted,
        message: `Failed to reach Google Vertex models endpoint: ${error instanceof Error ? error.message : String(error)}`,
      },
      { cause: error },
    );
  }

  const text = await response.text().catch(() => "");
  let json: unknown = {};
  if (text.trim().length > 0) {
    try {
      json = JSON.parse(text) as unknown;
    } catch {
      throw new ProviderContractError({
        kind: response.ok ? "unknown" : classifyHttpStatus(response.status).kind,
        retryable: !response.ok && classifyHttpStatus(response.status).retryable,
        message: `Failed to list Vertex models (HTTP ${String(response.status)}): invalid JSON response.`,
        detail: { status: response.status },
      });
    }
  }

  if (!response.ok) {
    const errObj =
      typeof json === "object" && json !== null ? (json as Record<string, unknown>) : undefined;
    const error = errObj?.error;
    const errMsg =
      typeof error === "string"
        ? error
        : typeof error === "object" &&
            error !== null &&
            typeof (error as { message?: unknown }).message === "string"
          ? (error as { message: string }).message
          : undefined;
    const { kind, retryable } = classifyHttpStatus(response.status);
    throw new ProviderContractError({
      kind,
      retryable,
      message:
        errMsg && errMsg.trim().length > 0
          ? `Failed to list Vertex models (HTTP ${String(response.status)}): ${errMsg.trim()}`
          : `Failed to list Vertex models (HTTP ${String(response.status)}).`,
      detail: { status: response.status },
    });
  }

  return json;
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
  let pageToken: string | undefined;

  do {
    const url = vertexPublisherModelsListUrl(project, location, pageToken, options.baseUrl);
    const json = await fetchVertexModelsPage(url, accessToken, options.fetch, options.signal);
    allProfiles.push(...parseVertexCatalogPayload(json));

    pageToken =
      typeof json === "object" && json !== null && "nextPageToken" in json
        ? readOptionalTrimmedString((json as { nextPageToken?: unknown }).nextPageToken)
        : undefined;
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
