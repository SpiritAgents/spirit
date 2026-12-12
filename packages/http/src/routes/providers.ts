import { isLoopbackHttpRequest } from "../http-io.js";
import {
  BadRequestError,
  decodeOptionalSetActiveModel,
  decodeProviderCredentialChannels,
  decodeProviderModelIntentEntry,
  decodeProviderModelIntentPatch,
  optionalBoolean,
  optionalJsonObjectField,
  optionalRecordOfStrings,
  optionalString,
  optionalStringArray,
  requireObject,
  requireString,
} from "../payload-decoders.js";
import type { StaticApiRoute } from "./router.js";

function decodeProviderModelIntentArray(value: unknown, fieldPath: string) {
  if (!Array.isArray(value)) {
    throw new BadRequestError(`Expected "${fieldPath}" to be an array.`);
  }
  return value.map((entry, idx) => decodeProviderModelIntentEntry(entry, `${fieldPath}[${idx}]`));
}

export const providerRoutes: readonly StaticApiRoute[] = [
  {
    method: "GET",
    path: "/api/providers/catalog",
    handler: ({ searchParams, runHostCommand }) => {
      const locale = searchParams.get("locale")?.trim() || undefined;
      return runHostCommand("providerListCatalog", { request: locale ? { locale } : {} });
    },
  },
  {
    method: "GET",
    path: "/api/providers/instances",
    handler: ({ searchParams, runHostCommand }) => {
      const locale = searchParams.get("locale")?.trim() || undefined;
      return runHostCommand("providerListInstances", { request: locale ? { locale } : {} });
    },
  },
  {
    method: "POST",
    path: "/api/providers/connect",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const extensionId = requireString(obj, "extensionId", { nonEmpty: true });
      const providerId = requireString(obj, "providerId", { nonEmpty: true });
      const instanceId = optionalString(obj, "instanceId");
      const requestedSlug = optionalString(obj, "requestedSlug");
      const label = optionalString(obj, "label");
      const enabled = optionalBoolean(obj, "enabled");
      const config = optionalJsonObjectField(obj, "config");
      const credentials = optionalRecordOfStrings(obj, "credentials");
      const credentialChannels =
        obj.credentialChannels !== undefined
          ? decodeProviderCredentialChannels(obj.credentialChannels, "credentialChannels")
          : undefined;
      const models =
        obj.models !== undefined ? decodeProviderModelIntentArray(obj.models, "models") : undefined;
      const setActiveModel = decodeOptionalSetActiveModel(obj, "setActiveModel");
      const skipTestConnection = optionalBoolean(obj, "skipTestConnection");
      const primeCatalog = optionalBoolean(obj, "primeCatalog");
      return runHostCommand("providerConnect", {
        request: {
          extensionId,
          providerId,
          ...(instanceId !== undefined ? { instanceId } : {}),
          ...(requestedSlug !== undefined ? { requestedSlug } : {}),
          ...(label !== undefined ? { label } : {}),
          ...(enabled !== undefined ? { enabled } : {}),
          ...(config !== undefined ? { config } : {}),
          ...(credentials !== undefined ? { credentials } : {}),
          ...(credentialChannels !== undefined ? { credentialChannels } : {}),
          ...(models !== undefined ? { models } : {}),
          ...(setActiveModel !== undefined ? { setActiveModel } : {}),
          ...(skipTestConnection !== undefined ? { skipTestConnection } : {}),
          ...(primeCatalog !== undefined ? { primeCatalog } : {}),
        },
      });
    },
  },
  {
    method: "POST",
    path: "/api/providers/disconnect",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const instanceId = requireString(obj, "instanceId", { nonEmpty: true });
      const extraCredentialSlots = optionalStringArray(obj, "extraCredentialSlots");
      return runHostCommand("providerDisconnect", {
        request: {
          instanceId,
          ...(extraCredentialSlots !== undefined ? { extraCredentialSlots } : {}),
        },
      });
    },
  },
  {
    method: "POST",
    path: "/api/providers/models/refresh",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const instanceId = requireString(obj, "instanceId", { nonEmpty: true });
      const force = optionalBoolean(obj, "force");
      return runHostCommand("providerModelsRefresh", {
        request: {
          instanceId,
          ...(force !== undefined ? { force } : {}),
        },
      });
    },
  },
  {
    method: "POST",
    path: "/api/providers/models/add",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const instanceId = requireString(obj, "instanceId", { nonEmpty: true });
      const models = decodeProviderModelIntentArray(obj.models, "models");
      const setActiveModel = decodeOptionalSetActiveModel(obj, "setActiveModel");
      return runHostCommand("providerModelsAdd", {
        request: {
          instanceId,
          models,
          ...(setActiveModel !== undefined ? { setActiveModel } : {}),
        },
      });
    },
  },
  {
    method: "POST",
    path: "/api/providers/models/update",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const instanceId = requireString(obj, "instanceId", { nonEmpty: true });
      const modelName = requireString(obj, "modelName", { nonEmpty: true });
      const patch = decodeProviderModelIntentPatch(obj.patch, "patch");
      return runHostCommand("providerModelsUpdate", {
        request: {
          instanceId,
          modelName,
          patch,
        },
      });
    },
  },
  {
    method: "POST",
    path: "/api/providers/auth/begin",
    handler: ({ request, body, runHostCommand }) => {
      const obj = requireObject(body);
      const extensionId = requireString(obj, "extensionId", { nonEmpty: true });
      const providerId = requireString(obj, "providerId", { nonEmpty: true });
      const instanceId = optionalString(obj, "instanceId");
      const requestedSlug = optionalString(obj, "requestedSlug");
      const config = optionalJsonObjectField(obj, "config");
      const requestedLoopback = optionalBoolean(obj, "loopbackAvailable");
      const loopbackAvailable = isLoopbackHttpRequest(request) && requestedLoopback !== false;
      return runHostCommand("providerAuthBegin", {
        request: {
          extensionId,
          providerId,
          ...(instanceId !== undefined ? { instanceId } : {}),
          ...(requestedSlug !== undefined ? { requestedSlug } : {}),
          ...(config !== undefined ? { config } : {}),
          loopbackAvailable,
        },
      });
    },
  },
  {
    method: "POST",
    path: "/api/providers/auth/poll",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const sessionId = requireString(obj, "sessionId", { nonEmpty: true });
      const advance = optionalBoolean(obj, "advance");
      return runHostCommand("providerAuthPoll", {
        request: {
          sessionId,
          ...(advance !== undefined ? { advance } : {}),
        },
      });
    },
  },
  {
    method: "POST",
    path: "/api/providers/auth/cancel",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const sessionId = requireString(obj, "sessionId", { nonEmpty: true });
      return runHostCommand("providerAuthCancel", {
        request: { sessionId },
      });
    },
  },
];
