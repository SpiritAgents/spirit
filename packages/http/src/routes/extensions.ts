import {
  decodeExtensionSettingValues,
  optionalString,
  requireBoolean,
  requireObject,
  requireString,
} from "../payload-decoders.js";
import type { StaticApiRoute } from "./router.js";

export const extensionRoutes: readonly StaticApiRoute[] = [
  {
    method: "POST",
    path: "/api/extensions",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const archiveBase64 = requireString(obj, "archiveBase64", { nonEmpty: true });
      const fileName = optionalString(obj, "fileName");
      return runHostCommand("importExtension", {
        request: {
          archiveBase64,
          ...(fileName !== undefined ? { fileName } : {}),
        },
      });
    },
  },
  {
    method: "POST",
    path: "/api/extensions/install-built-in",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const id = requireString(obj, "id", { nonEmpty: true });
      return runHostCommand("installBuiltInExtension", { request: { id } });
    },
  },
  {
    method: "POST",
    path: "/api/extensions/install",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const name = requireString(obj, "name", { nonEmpty: true });
      const marketplace = optionalString(obj, "marketplace");
      return runHostCommand("installMarketplaceExtension", {
        request: {
          name,
          ...(marketplace !== undefined ? { marketplace } : {}),
        },
      });
    },
  },
  {
    method: "POST",
    path: "/api/extensions/update",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const id = requireString(obj, "id", { nonEmpty: true });
      return runHostCommand("updateExtension", { request: { id } });
    },
  },
  {
    method: "POST",
    path: "/api/marketplaces/add",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const locator = requireString(obj, "locator", { nonEmpty: true });
      const ref = optionalString(obj, "ref");
      return runHostCommand("addMarketplaceSource", {
        request: {
          locator,
          ...(ref !== undefined ? { ref } : {}),
        },
      });
    },
  },
  {
    method: "POST",
    path: "/api/marketplaces/remove",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const name = requireString(obj, "name", { nonEmpty: true });
      return runHostCommand("removeMarketplaceSource", { request: { name } });
    },
  },
  {
    method: "POST",
    path: "/api/extensions/enabled",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const id = requireString(obj, "id", { nonEmpty: true });
      const enabled = requireBoolean(obj, "enabled");
      return runHostCommand("setExtensionEnabled", {
        request: { id, enabled },
      });
    },
  },
  {
    method: "POST",
    path: "/api/extensions/settings",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const id = requireString(obj, "id", { nonEmpty: true });
      const values = decodeExtensionSettingValues(obj.values, "values");
      return runHostCommand("updateExtensionSettings", {
        request: { id, values },
      });
    },
  },
  {
    method: "POST",
    path: "/api/extensions/remove",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const id = requireString(obj, "id", { nonEmpty: true });
      return runHostCommand("deleteExtension", { request: { id } });
    },
  },
  {
    method: "POST",
    path: "/api/extensions/action",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const id = requireString(obj, "id", { nonEmpty: true });
      const actionId = requireString(obj, "actionId", { nonEmpty: true });
      return runHostCommand("invokeExtensionAction", {
        request: {
          id,
          actionId,
          ...(obj.params !== undefined ? { params: obj.params } : {}),
        },
      });
    },
  },
];
