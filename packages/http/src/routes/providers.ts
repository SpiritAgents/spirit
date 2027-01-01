import { isLoopbackHttpRequest } from "../http-io.js";
import {
  BadRequestError,
  decodeOptionalSetActiveModel,
  decodeProviderCredentialChannels,
  decodeProviderManualModelEntry,
  decodeProviderModelPreferencesPatch,
  optionalBoolean,
  optionalJsonObjectField,
  optionalRecordOfStrings,
  optionalString,
  optionalStringArray,
  requireObject,
  requireString,
} from "../payload-decoders.js";
import type { StaticApiRoute } from "./router.js";

function decodeProviderManualModelArray(value: unknown, fieldPath: string) {
  if (!Array.isArray(value)) {
    throw new BadRequestError(`Expected "${fieldPath}" to be an array.`);
  }
  return value.map((entry, idx) => decodeProviderManualModelEntry(entry, `${fieldPath}[${idx}]`));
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
      const manualModels =
        obj.manualModels !== undefined
          ? decodeProviderManualModelArray(obj.manualModels, "manualModels")
          : undefined;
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
          ...(manualModels !== undefined ? { manualModels } : {}),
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
    path: "/api/providers/manual-models/add",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const instanceId = requireString(obj, "instanceId", { nonEmpty: true });
      const models = decodeProviderManualModelArray(obj.models, "models");
      const setActiveModel = decodeOptionalSetActiveModel(obj, "setActiveModel");
      return runHostCommand("providerManualModelsAdd", {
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
    path: "/api/providers/manual-models/replace",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      return runHostCommand("providerManualModelsReplace", {
        request: {
          instanceId: requireString(obj, "instanceId", { nonEmpty: true }),
          expectedModels: decodeProviderManualModelArray(obj.expectedModels, "expectedModels"),
          models: decodeProviderManualModelArray(obj.models, "models"),
        },
      });
    },
  },
  {
    method: "POST",
    path: "/api/providers/manual-models/remove",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const instanceId = requireString(obj, "instanceId", { nonEmpty: true });
      const modelName = requireString(obj, "modelName", { nonEmpty: true });
      return runHostCommand("providerManualModelsRemove", {
        request: {
          instanceId,
          modelName,
        },
      });
    },
  },
  {
    method: "POST",
    path: "/api/providers/models/preferences",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const instanceId = requireString(obj, "instanceId", { nonEmpty: true });
      const modelName = requireString(obj, "modelName", { nonEmpty: true });
      const patch = decodeProviderModelPreferencesPatch(obj.patch, "patch");
      return runHostCommand("providerModelsUpdatePreferences", {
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
      const authorizationCode = optionalString(obj, "authorizationCode");
      const confirmInstall = optionalString(obj, "confirmInstall", { nonEmpty: true });
      if (confirmInstall !== undefined && (authorizationCode !== undefined || advance === false)) {
        throw new BadRequestError(
          "Expected only an installation confirmation on an advancing poll.",
        );
      }
      return runHostCommand("providerAuthPoll", {
        request: {
          sessionId,
          ...(advance !== undefined ? { advance } : {}),
          ...(authorizationCode !== undefined ? { authorizationCode } : {}),
          ...(confirmInstall !== undefined ? { confirmInstall } : {}),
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
