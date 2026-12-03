/** Google Vertex AI endpoint derivation (no SDK dependencies). */

export const DEFAULT_VERTEX_LOCATION = "us-central1";
export const DEFAULT_VERTEX_EXPRESS_BASE_URL =
  "https://aiplatform.googleapis.com/v1/publishers/google";

function trimTrailingSlashes(value: string): string {
  return value.trim().replace(/\/+$/u, "");
}

export function normalizeVertexLocation(location: string): string {
  return location.trim().toLowerCase();
}

export function normalizeVertexProject(project: string): string {
  return project.trim();
}

export function vertexApiBaseFromProjectAndLocation(project: string, location: string): string {
  const normalizedProject = normalizeVertexProject(project);
  const normalizedLocation = normalizeVertexLocation(location);
  if (!normalizedProject || !normalizedLocation) {
    return "https://us-central1-aiplatform.googleapis.com/v1/projects/YOUR_PROJECT_ID/locations/us-central1";
  }

  const baseHost =
    normalizedLocation === "global"
      ? "aiplatform.googleapis.com"
      : `${normalizedLocation}-aiplatform.googleapis.com`;
  return `https://${baseHost}/v1/projects/${normalizedProject}/locations/${normalizedLocation}`;
}

/** Vertex publisher models list URL (`.../publishers/google/models`). */
export function vertexPublisherModelsListUrl(
  project: string,
  location: string,
  pageToken?: string,
  baseUrlOverride?: string,
): string {
  const base = trimTrailingSlashes(
    baseUrlOverride?.trim() || vertexApiBaseFromProjectAndLocation(project, location),
  );
  const url = new URL(
    base.endsWith("/publishers/google") ? `${base}/models` : `${base}/publishers/google/models`,
  );
  url.searchParams.set("pageSize", "100");
  if (pageToken && pageToken.trim().length > 0) {
    url.searchParams.set("pageToken", pageToken.trim());
  }
  return url.toString();
}

export function extractVertexProjectAndLocationFromApiBase(baseUrl: string): {
  project?: string;
  location?: string;
} {
  const normalized = trimTrailingSlashes(baseUrl);
  const match = normalized.match(
    /^https:\/\/(?:([a-z0-9-]+)-)?aiplatform\.googleapis\.com\/v1\/projects\/([^/]+)\/locations\/([^/]+)/iu,
  );
  if (!match) {
    return {};
  }

  const [, locationPrefix, project, location] = match;
  const resolvedLocation =
    locationPrefix && locationPrefix.length > 0
      ? locationPrefix.toLowerCase()
      : location?.toLowerCase();
  return {
    ...(project ? { project } : {}),
    ...(resolvedLocation ? { location: resolvedLocation } : {}),
  };
}

export function isVertexExpressApiBase(baseUrl: string | undefined): boolean {
  if (!baseUrl) {
    return false;
  }
  const normalized = trimTrailingSlashes(baseUrl).toLowerCase();
  return normalized.startsWith(DEFAULT_VERTEX_EXPRESS_BASE_URL.toLowerCase());
}
