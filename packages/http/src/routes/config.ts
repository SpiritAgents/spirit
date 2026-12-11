import {
  WORKSPACE_BINDINGS,
  decodeOptionalClientHost,
  decodeUpdateConfigRequest,
  optionalBoolean,
  optionalEnum,
  optionalObject,
  optionalString,
  requireObject,
  requireString,
} from "../payload-decoders.js";
import type { StaticApiRoute } from "./router.js";

export const configRoutes: readonly StaticApiRoute[] = [
  {
    method: "GET",
    path: "/api/health",
    handler: () => ({ ok: true }),
  },
  {
    method: "POST",
    path: "/api/bootstrap",
    handler: ({ body, runHostCommand }) => {
      const obj = optionalObject(body);
      const workspaceRoot = optionalString(obj, "workspaceRoot");
      const workspaceBinding = optionalEnum(obj, "workspaceBinding", WORKSPACE_BINDINGS);
      const isolateSession = optionalBoolean(obj, "isolateSession");
      const clientHost = decodeOptionalClientHost(obj, "clientHost");
      const locale = optionalString(obj, "locale");
      return runHostCommand("bootstrap", {
        request: {
          ...(workspaceRoot !== undefined ? { workspaceRoot } : {}),
          ...(workspaceBinding !== undefined ? { workspaceBinding } : {}),
          ...(isolateSession !== undefined ? { isolateSession } : {}),
          ...(clientHost !== undefined ? { clientHost } : {}),
          ...(locale !== undefined ? { locale } : {}),
        },
      });
    },
  },
  {
    method: "POST",
    path: "/api/locale",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const locale = requireString(obj, "locale", { nonEmpty: true });
      return runHostCommand("syncLocale", { request: { locale } });
    },
  },
  {
    method: "POST",
    path: "/api/config",
    handler: ({ body, runHostCommand }) => {
      const request = decodeUpdateConfigRequest(body);
      return runHostCommand("updateConfig", { request });
    },
  },
  {
    method: "POST",
    path: "/api/link-preview",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const url = requireString(obj, "url", { nonEmpty: true });
      return runHostCommand("fetchLinkPreview", { request: { url } });
    },
  },
];
