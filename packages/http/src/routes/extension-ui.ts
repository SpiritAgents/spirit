import { parseExtensionUiUrl } from "@spiritagent/extensions/ui-protocol";

import type { ExtensionUiGrantScope } from "../extension-ui-grants.js";
import {
  BadRequestError,
  decodeExtensionTabChromePatch,
  decodeWebWindowId,
  optionalBoolean,
  optionalString,
  requireObject,
  requireString,
  requireStringArray,
} from "../payload-decoders.js";
import type { StaticApiRoute } from "./router.js";

function parseExtensionUiGrantRequest(
  body: Record<string, unknown>,
): { scope: ExtensionUiGrantScope; channelId?: string } | null {
  const kind = body.kind;
  const extensionId = typeof body.extensionId === "string" ? body.extensionId : "";
  if (kind === "page" || kind === "view" || kind === "tab") {
    const contributionId = typeof body.contributionId === "string" ? body.contributionId : "";
    const instanceId = typeof body.instanceId === "string" ? body.instanceId : "";
    const channelId =
      typeof body.channelId === "string" && body.channelId.trim()
        ? body.channelId.trim()
        : undefined;
    const probe = parseExtensionUiUrl(
      new URL(
        `spirit://extension-ui/${kind}/${encodeURIComponent(extensionId)}/${encodeURIComponent(contributionId)}/${encodeURIComponent(instanceId)}/index.html`,
      ),
    );
    if (probe.kind !== kind) {
      return null;
    }
    return {
      scope: {
        kind,
        extensionId: probe.extensionId,
        contributionId: probe.contributionId,
        instanceId: probe.instanceId,
      },
      ...(channelId ? { channelId } : {}),
    };
  }
  if (kind === "tab-icon") {
    const iconPath = typeof body.iconPath === "string" ? body.iconPath : "";
    if (!iconPath) {
      return null;
    }
    const encodedIconPath = iconPath.split("/").map(encodeURIComponent).join("/");
    const probe = parseExtensionUiUrl(
      new URL(
        `spirit://extension-ui/tab-icon/${encodeURIComponent(extensionId)}/${encodedIconPath}`,
      ),
    );
    if (probe.kind !== "tab-icon") {
      return null;
    }
    return {
      scope: {
        kind: "tab-icon",
        extensionId: probe.extensionId,
        iconPath: probe.iconPath,
      },
    };
  }
  return null;
}

function decodeExtensionSearch(obj: Record<string, unknown>) {
  return {
    windowId: decodeWebWindowId(obj.windowId),
    viewingSessionId: requireString(obj, "viewingSessionId", { nonEmpty: true, trim: true }),
    extensionId: requireString(obj, "extensionId", { nonEmpty: true }),
    contributionId: requireString(obj, "contributionId", { nonEmpty: true }),
    path: requireStringArray(obj, "path"),
  };
}

export const extensionUiRoutes: readonly StaticApiRoute[] = [
  {
    method: "POST",
    path: "/api/extensions/ui-grant",
    handler: ({ body, response, deviceId, grantRegistry }) => {
      const obj = requireObject(body);
      const parsedGrant = parseExtensionUiGrantRequest(obj);
      if (!parsedGrant) {
        throw new BadRequestError("Invalid extension UI grant request.");
      }
      const minted = grantRegistry.mint(
        deviceId,
        parsedGrant.scope,
        parsedGrant.channelId ? { channelId: parsedGrant.channelId } : undefined,
      );
      response.setHeader("Cache-Control", "no-store");
      return { url: minted.url };
    },
  },
  {
    method: "POST",
    path: "/api/extensions/page-request",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const windowId = decodeWebWindowId(obj.windowId);
      const extensionId = requireString(obj, "extensionId", { nonEmpty: true });
      const kind = obj.kind;
      if (kind !== "page" && kind !== "view" && kind !== "tab") {
        throw new BadRequestError("Invalid extension page kind.");
      }
      const contributionId = requireString(obj, "contributionId", { nonEmpty: true });
      const instanceId = requireString(obj, "instanceId", { nonEmpty: true });
      const method = requireString(obj, "method", { nonEmpty: true });
      return runHostCommand("invokeExtensionPageRequest", {
        kind,
        windowId,
        ...(kind === "page"
          ? {
              viewingSessionId: requireString(obj, "viewingSessionId", {
                nonEmpty: true,
                trim: true,
              }),
            }
          : {}),
        extensionId,
        contributionId,
        instanceId,
        method,
        ...(obj.params !== undefined ? { params: obj.params } : {}),
      });
    },
  },
  {
    method: "POST",
    path: "/api/extensions/tab-chrome",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const windowId = decodeWebWindowId(obj.windowId);
      const extensionId = requireString(obj, "extensionId", { nonEmpty: true });
      const instanceId = requireString(obj, "instanceId", { nonEmpty: true });
      const patch = decodeExtensionTabChromePatch(obj.patch, "patch");
      return runHostCommand("setExtensionTabChrome", {
        windowId,
        extensionId,
        instanceId,
        patch,
      });
    },
  },
  {
    method: "POST",
    path: "/api/extensions/open-link",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const windowId = decodeWebWindowId(obj.windowId);
      const url = requireString(obj, "url", { nonEmpty: true });
      const sourceTabId = optionalString(obj, "sourceTabId");
      return runHostCommand("openExtensionLink", {
        windowId,
        url,
        ...(sourceTabId !== undefined ? { sourceTabId } : {}),
      });
    },
  },
  {
    method: "POST",
    path: "/api/extensions/search",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const scope = obj.scope;
      if (scope !== "all" && scope !== "tab") {
        throw new BadRequestError("Invalid search scope.");
      }
      const cursor = optionalString(obj, "cursor");
      return runHostCommand("queryExtensionSearch", {
        ...decodeExtensionSearch(obj),
        pickerId: requireString(obj, "pickerId", { nonEmpty: true }),
        query: requireString(obj, "query"),
        scope,
        ...(cursor !== undefined ? { cursor } : {}),
      });
    },
  },
  {
    method: "POST",
    path: "/api/extensions/search-run",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      return runHostCommand("runExtensionSearchItem", {
        ...decodeExtensionSearch(obj),
        id: requireString(obj, "id", { nonEmpty: true }),
      });
    },
  },
  {
    method: "POST",
    path: "/api/extensions/host-reply",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const requestId = requireString(obj, "requestId", { nonEmpty: true, trim: true });
      const ok = optionalBoolean(obj, "ok");
      const error = optionalString(obj, "error");
      return runHostCommand("replyExtensionHostRequest", {
        request: {
          requestId,
          ...(ok !== undefined ? { ok } : {}),
          ...(obj.result !== undefined ? { result: obj.result } : {}),
          ...(error !== undefined ? { error } : {}),
        },
      });
    },
  },
  {
    method: "POST",
    path: "/api/extension-ui",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const requestId = requireString(obj, "requestId", { nonEmpty: true });
      return runHostCommand("resolveExtensionUi", {
        request: { requestId, result: obj.result },
      });
    },
  },
];
