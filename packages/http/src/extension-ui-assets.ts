import { readFile, stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { ResolvedExtensionUiAsset } from "@spiritagent/api/types";
import {
  assertResolvedViewFilePathReal,
  buildExtensionPageCsp,
  extensionAssetMimeType,
  injectExtensionPageRuntime,
  parseExtensionUiUrl,
} from "@spiritagent/extensions/ui-protocol";

import {
  EXTENSION_UI_SCOPED_PREFIX,
  type ExtensionUiGrantRegistry,
  matchesExtensionUiGrantScope,
} from "./extension-ui-grants.js";
import type { RunHostCommand } from "./routes/router.js";

function resolveExtensionUiPageRuntimePath(
  explicitPath: string | undefined,
  staticRoot: string | undefined,
): string {
  if (explicitPath) {
    return path.resolve(explicitPath);
  }
  if (staticRoot) {
    return path.join(path.resolve(staticRoot), "extension-ui", "page-runtime.js");
  }
  return path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "..",
    "..",
    "web",
    "dist",
    "extension-ui",
    "page-runtime.js",
  );
}

function hasUnsafeRawPathSegment(segments: readonly string[]): boolean {
  if (segments.length === 0) {
    return true;
  }
  for (const segment of segments) {
    if (!segment || segment === "." || segment === "..") {
      return true;
    }
    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      return true;
    }
    if (decoded === "." || decoded === ".." || decoded.includes("\\") || decoded.includes("\0")) {
      return true;
    }
  }
  return false;
}

function resolveRequestOrigin(request: IncomingMessage): string {
  const protocol =
    "encrypted" in request.socket && (request.socket as { encrypted?: boolean }).encrypted
      ? "https"
      : "http";
  const hostHeader = Array.isArray(request.headers.host)
    ? request.headers.host[0]
    : request.headers.host;
  return `${protocol}://${hostHeader?.trim() || "localhost"}`;
}

export async function handleScopedExtensionUiRequest({
  request,
  response,
  rawPathname,
  grantRegistry,
  runHostCommand,
  extensionUiPageRuntimePath,
  staticRoot,
}: {
  request: IncomingMessage;
  response: ServerResponse;
  rawPathname: string;
  grantRegistry: ExtensionUiGrantRegistry;
  runHostCommand: RunHostCommand;
  extensionUiPageRuntimePath?: string;
  staticRoot?: string;
}): Promise<void> {
  const baseHeaders: Record<string, string> = {
    "Access-Control-Allow-Origin": "*",
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
  };
  const sendError = (statusCode: number, message: string) => {
    response.writeHead(statusCode, {
      ...baseHeaders,
      "Content-Type": "text/plain; charset=utf-8",
    });
    response.end(request.method === "HEAD" ? undefined : message);
  };

  const method = request.method?.toUpperCase() ?? "";
  if (method !== "GET" && method !== "HEAD") {
    sendError(405, "Method Not Allowed");
    return;
  }

  if (!rawPathname.startsWith(EXTENSION_UI_SCOPED_PREFIX)) {
    sendError(401, "Unauthorized");
    return;
  }

  const remainder = rawPathname.slice(EXTENSION_UI_SCOPED_PREFIX.length);
  const slashIndex = remainder.indexOf("/");
  if (slashIndex <= 0) {
    sendError(401, "Unauthorized");
    return;
  }

  const grantToken = remainder.slice(0, slashIndex);
  const grant = grantRegistry.getValid(grantToken);
  if (!grant) {
    sendError(401, "Unauthorized");
    return;
  }

  const rawRest = remainder.slice(slashIndex + 1);
  const rawSegments = rawRest.split("/");
  if (hasUnsafeRawPathSegment(rawSegments)) {
    sendError(400, "Illegal extension UI path");
    return;
  }

  let syntheticUrl: URL;
  try {
    syntheticUrl = new URL(`spirit://extension-ui/${rawSegments.join("/")}`);
  } catch {
    sendError(400, "Illegal extension UI path");
    return;
  }

  const parsed = parseExtensionUiUrl(syntheticUrl);
  if (parsed.kind === "invalid") {
    sendError(400, parsed.reason);
    return;
  }

  if (!matchesExtensionUiGrantScope(grant, parsed)) {
    sendError(403, "Forbidden");
    return;
  }

  if (parsed.kind === "page-runtime") {
    try {
      const runtimePath = resolveExtensionUiPageRuntimePath(extensionUiPageRuntimePath, staticRoot);
      const info = await stat(runtimePath);
      if (!info.isFile()) {
        sendError(404, "Not Found");
        return;
      }
      const body = await readFile(runtimePath);
      response.writeHead(200, {
        ...baseHeaders,
        "Content-Type": "text/javascript; charset=utf-8",
      });
      response.end(method === "HEAD" ? undefined : body);
    } catch {
      sendError(404, "Not Found");
    }
    return;
  }

  if (parsed.kind === "page" || parsed.kind === "view" || parsed.kind === "tab") {
    const resolved = (await runHostCommand("resolveExtensionUiAsset", {
      request: {
        kind: parsed.kind,
        extensionId: parsed.extensionId,
        id: parsed.contributionId,
      },
    })) as ResolvedExtensionUiAsset | null;
    if (
      !resolved ||
      typeof resolved.filePath !== "string" ||
      typeof resolved.extensionRoot !== "string"
    ) {
      sendError(404, "Not Found");
      return;
    }

    const candidatePath =
      parsed.assetPath === "index.html"
        ? resolved.filePath
        : path.join(path.dirname(resolved.filePath), ...parsed.assetPath.split("/"));

    let realFilePath: string;
    try {
      realFilePath = await assertResolvedViewFilePathReal(candidatePath, resolved.extensionRoot);
    } catch (error) {
      const code =
        typeof error === "object" && error !== null && "code" in error
          ? (error as { code?: unknown }).code
          : undefined;
      if (code === "ENOENT" || code === "ENOTDIR") {
        sendError(404, "Not Found");
        return;
      }
      sendError(403, "Forbidden");
      return;
    }

    try {
      const info = await stat(realFilePath);
      if (!info.isFile()) {
        sendError(404, "Not Found");
        return;
      }
      if (parsed.assetPath === "index.html") {
        const html = await readFile(realFilePath, "utf8");
        const scopedRuntimeUrl = `${EXTENSION_UI_SCOPED_PREFIX}${grant.token}/page-runtime.js`;
        const assetOriginPrefix = `${resolveRequestOrigin(request)}${EXTENSION_UI_SCOPED_PREFIX}${grant.token}/`;
        const body = injectExtensionPageRuntime(html, scopedRuntimeUrl);
        response.writeHead(200, {
          ...baseHeaders,
          "Content-Type": "text/html; charset=utf-8",
          "Content-Security-Policy": buildExtensionPageCsp({ assetOriginPrefix }),
        });
        response.end(method === "HEAD" ? undefined : body);
        return;
      }

      const body = await readFile(realFilePath);
      response.writeHead(200, {
        ...baseHeaders,
        "Content-Type": extensionAssetMimeType(realFilePath),
        ...(realFilePath.toLowerCase().endsWith(".svg")
          ? { "Content-Security-Policy": "default-src 'none'; script-src 'none'" }
          : realFilePath.toLowerCase().endsWith(".html")
            ? { "Content-Security-Policy": "sandbox; default-src 'none'" }
            : {}),
      });
      response.end(method === "HEAD" ? undefined : body);
    } catch {
      sendError(404, "Not Found");
    }
    return;
  }

  if (parsed.kind === "tab-icon") {
    const resolved = (await runHostCommand("resolveExtensionUiAsset", {
      request: {
        kind: "icon",
        extensionId: parsed.extensionId,
        path: parsed.iconPath,
      },
    })) as ResolvedExtensionUiAsset | null;
    if (
      !resolved ||
      typeof resolved.filePath !== "string" ||
      typeof resolved.extensionRoot !== "string"
    ) {
      sendError(404, "Not Found");
      return;
    }

    let realFilePath: string;
    try {
      realFilePath = await assertResolvedViewFilePathReal(
        resolved.filePath,
        resolved.extensionRoot,
      );
    } catch (error) {
      const code =
        typeof error === "object" && error !== null && "code" in error
          ? (error as { code?: unknown }).code
          : undefined;
      if (code === "ENOENT" || code === "ENOTDIR") {
        sendError(404, "Not Found");
        return;
      }
      sendError(403, "Forbidden");
      return;
    }

    try {
      const info = await stat(realFilePath);
      if (!info.isFile()) {
        sendError(404, "Not Found");
        return;
      }
      const body = await readFile(realFilePath);
      response.writeHead(200, {
        ...baseHeaders,
        "Content-Type": extensionAssetMimeType(realFilePath),
        ...(realFilePath.toLowerCase().endsWith(".svg")
          ? { "Content-Security-Policy": "default-src 'none'; script-src 'none'" }
          : realFilePath.toLowerCase().endsWith(".html")
            ? { "Content-Security-Policy": "sandbox; default-src 'none'" }
            : {}),
      });
      response.end(method === "HEAD" ? undefined : body);
    } catch {
      sendError(404, "Not Found");
    }
    return;
  }

  sendError(404, "Not Found");
}
