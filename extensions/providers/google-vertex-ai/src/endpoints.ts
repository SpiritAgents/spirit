/** Google Vertex AI endpoint derivation (no SDK dependencies). */

import { readNonEmptyString, stripTrailingSlashes } from "@spiritagent/provider/helpers";

export const DEFAULT_VERTEX_LOCATION = "us-central1";
export const DEFAULT_VERTEX_EXPRESS_BASE_URL =
  "https://aiplatform.googleapis.com/v1/publishers/google";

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
  const base = stripTrailingSlashes(
    readNonEmptyString(baseUrlOverride) ?? vertexApiBaseFromProjectAndLocation(project, location),
  );
  const url = new URL(
    base.endsWith("/publishers/google") ? `${base}/models` : `${base}/publishers/google/models`,
  );
  url.searchParams.set("pageSize", "100");
  const normalizedPageToken = readNonEmptyString(pageToken);
  if (normalizedPageToken) {
    url.searchParams.set("pageToken", normalizedPageToken);
  }
  return url.toString();
}
