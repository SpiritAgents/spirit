import type { IncomingMessage, ServerResponse } from "node:http";

import {
  buildMcpAppSandboxOuterCsp,
  buildMcpAppSandboxProxyHtml,
  MCP_APP_SANDBOX_PATH,
} from "@spiritagent/mcp";

import { extractHostnameFromHostHeader, formatHostForUrl } from "./http-io.js";

export function resolveMcpAppSandboxUrlForRequest(
  request: IncomingMessage,
  fallbackHost: string,
  sandboxPort: number,
): string {
  const hostname = extractHostnameFromHostHeader(request.headers.host);
  const hostForUrl = hostname ? formatHostForUrl(hostname) : formatHostForUrl(fallbackHost);
  return `http://${hostForUrl}:${sandboxPort}${MCP_APP_SANDBOX_PATH}`;
}

function buildAllowedSandboxParentOrigins(
  request: IncomingMessage,
  options: { bindHost: string; mainPort: number; allowDevViteOrigin: boolean },
): string[] {
  const origins = new Set<string>();
  const reqHostname = extractHostnameFromHostHeader(request.headers.host);
  const effectiveHost = reqHostname ?? options.bindHost;
  const isLoopback =
    effectiveHost === "127.0.0.1" ||
    effectiveHost === "localhost" ||
    effectiveHost === "::1" ||
    effectiveHost === "[::1]";

  if (isLoopback) {
    origins.add(`http://127.0.0.1:${options.mainPort}`);
    origins.add(`http://localhost:${options.mainPort}`);
    origins.add(`http://[::1]:${options.mainPort}`);
    if (options.allowDevViteOrigin) {
      origins.add("http://127.0.0.1:5173");
      origins.add("http://localhost:5173");
    }
  } else {
    const formatted = formatHostForUrl(effectiveHost);
    origins.add(`http://${formatted}:${options.mainPort}`);
    origins.add(`https://${formatted}:${options.mainPort}`);
  }
  return [...origins];
}

export function handleMcpAppSandboxRequest(
  request: IncomingMessage,
  response: ServerResponse,
  options: { bindHost: string; mainPort: number; allowDevViteOrigin: boolean },
): void {
  const method = request.method?.toUpperCase() ?? "";
  let pathname = "/";
  try {
    pathname = new URL(request.url ?? "/", "http://localhost").pathname;
  } catch {
    pathname = "/";
  }

  if ((method !== "GET" && method !== "HEAD") || pathname !== MCP_APP_SANDBOX_PATH) {
    response.writeHead(404, {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    response.end("Not Found");
    return;
  }

  const allowedParentOrigins = buildAllowedSandboxParentOrigins(request, options);
  const html = buildMcpAppSandboxProxyHtml({ allowedParentOrigins });
  response.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy": buildMcpAppSandboxOuterCsp(allowedParentOrigins),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  if (method === "HEAD") {
    response.end();
    return;
  }
  response.end(html);
}
