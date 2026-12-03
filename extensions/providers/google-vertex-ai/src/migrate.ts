import type {
  JsonObject,
  ProviderLegacyMigrationInput,
  ProviderLegacyMigrationResult,
} from "@spiritagent/provider";

import {
  DEFAULT_VERTEX_LOCATION,
  extractVertexProjectAndLocationFromApiBase,
  isVertexExpressApiBase,
  normalizeVertexLocation,
  normalizeVertexProject,
} from "./endpoints.js";

export type VertexAuthMode = "service-account" | "adc" | "express";

export function migrateLegacyVertexConfig(
  input: ProviderLegacyMigrationInput,
): ProviderLegacyMigrationResult {
  const extracted = extractVertexProjectAndLocationFromApiBase(input.apiBase);
  const optionProject =
    typeof input.options?.project === "string"
      ? normalizeVertexProject(input.options.project)
      : typeof input.options?.vertexProject === "string"
        ? normalizeVertexProject(input.options.vertexProject)
        : undefined;
  const optionLocation =
    typeof input.options?.location === "string"
      ? normalizeVertexLocation(input.options.location)
      : typeof input.options?.vertexLocation === "string"
        ? normalizeVertexLocation(input.options.vertexLocation)
        : undefined;

  const project = optionProject || extracted.project;
  const location = optionLocation || extracted.location;

  const authOption =
    typeof input.options?.auth === "string" ? input.options.auth.trim().toLowerCase() : undefined;
  const authMode: VertexAuthMode =
    authOption === "express" || isVertexExpressApiBase(input.apiBase) || (!project && !location)
      ? "express"
      : authOption === "adc"
        ? "adc"
        : "service-account";

  const config: JsonObject = {
    authMode,
  };

  if (authMode !== "express") {
    if (project) {
      config.project = project;
    }
    config.location = location || DEFAULT_VERTEX_LOCATION;
  }

  const trimmedBase = input.apiBase.trim().replace(/\/+$/u, "");
  if (
    trimmedBase &&
    !isVertexExpressApiBase(trimmedBase) &&
    !extracted.project &&
    !extracted.location
  ) {
    config.baseUrl = trimmedBase;
  }

  const unmappedFields: string[] = [];
  if (input.headers && Object.keys(input.headers).length > 0) {
    unmappedFields.push("headers");
  }
  if (input.body && Object.keys(input.body).length > 0) {
    unmappedFields.push("body");
  }
  if (input.options) {
    for (const key of Object.keys(input.options)) {
      if (
        key === "project" ||
        key === "location" ||
        key === "vertexProject" ||
        key === "vertexLocation" ||
        key === "auth"
      ) {
        continue;
      }
      unmappedFields.push(`options.${key}`);
    }
  }

  return {
    config,
    credentialSlotRename: {
      vertexClientEmail: "clientEmail",
      vertexPrivateKey: "privateKey",
    },
    ...(unmappedFields.length > 0 ? { unmappedFields } : {}),
  };
}
