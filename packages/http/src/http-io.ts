import type { IncomingMessage, ServerResponse } from "node:http";
import { isIP } from "node:net";
import path from "node:path";
import { promisify } from "node:util";
import { brotliCompress, constants as zlibConstants, gzip } from "node:zlib";

import { PAGE_STATE_HEADER, PAGE_VIEW_HEADER } from "@spiritagent/api/types";

import { BadRequestError, isJsonObject } from "./payload-decoders.js";

export const MIN_COMPRESS_BYTES = 1024;

const brotliCompressAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

export function parseAcceptEncodingQ(request: IncomingMessage, encoding: string): number {
  const header = request.headers["accept-encoding"];
  const raw = Array.isArray(header) ? header.join(",") : header;
  if (!raw) {
    return 0;
  }
  const target = encoding.toLowerCase();
  let matchedQ: number | undefined;
  let wildcardQ: number | undefined;
  for (const part of raw.split(",")) {
    const [rawName, ...params] = part.trim().split(";");
    const name = rawName?.trim().toLowerCase();
    if (!name) {
      continue;
    }
    let q = 1;
    for (const param of params) {
      const [k, v] = param.trim().split("=");
      if (k?.trim().toLowerCase() === "q" && v !== undefined) {
        const parsed = Number.parseFloat(v.trim());
        q = Number.isFinite(parsed) ? parsed : 0;
      }
    }
    if (name === target) {
      matchedQ = q;
    } else if (name === "*") {
      wildcardQ = q;
    }
  }
  return matchedQ ?? wildcardQ ?? 0;
}

export function acceptsEncoding(request: IncomingMessage, encoding: "br" | "gzip"): boolean {
  return parseAcceptEncodingQ(request, encoding) > 0;
}

export function negotiateContentEncoding(request: IncomingMessage): "br" | "gzip" | undefined {
  const brQ = parseAcceptEncodingQ(request, "br");
  const gzipQ = parseAcceptEncodingQ(request, "gzip");
  if (brQ <= 0 && gzipQ <= 0) {
    return undefined;
  }
  return brQ >= gzipQ ? "br" : "gzip";
}

export function isCompressibleContentType(contentType: string): boolean {
  return (
    contentType.startsWith("text/") ||
    contentType.startsWith("application/json") ||
    contentType.startsWith("image/svg+xml")
  );
}

export function appendVaryHeader(response: ServerResponse, token: string): void {
  const existing = response.getHeader("Vary");
  if (!existing) {
    response.setHeader("Vary", token);
    return;
  }
  const existingStr = Array.isArray(existing) ? existing.join(", ") : String(existing);
  const parts = existingStr
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);
  if (!parts.includes(token.toLowerCase())) {
    response.setHeader("Vary", `${existingStr}, ${token}`);
  }
}

export async function compressBuffer(raw: Buffer, encoding: "br" | "gzip"): Promise<Buffer> {
  if (encoding === "br") {
    return brotliCompressAsync(raw, {
      params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 },
    });
  }
  return gzipAsync(raw, { level: 6 });
}

export async function writeCompressedResponse(
  request: IncomingMessage,
  response: ServerResponse,
  statusCode: number,
  contentType: string,
  raw: Buffer,
  extraHeaders?: Record<string, string>,
): Promise<void> {
  if (response.headersSent || response.destroyed || response.writableEnded) {
    return;
  }
  const isHead = request.method?.toUpperCase() === "HEAD";
  const encoding = raw.length >= MIN_COMPRESS_BYTES ? negotiateContentEncoding(request) : undefined;
  if (encoding) {
    const compressed = await compressBuffer(raw, encoding);
    if (response.headersSent || response.destroyed || response.writableEnded) {
      return;
    }
    appendVaryHeader(response, "Accept-Encoding");
    response.writeHead(statusCode, {
      ...extraHeaders,
      "Content-Type": contentType,
      "Content-Encoding": encoding,
      "Content-Length": String(compressed.length),
    });
    response.end(isHead ? undefined : compressed);
    return;
  }
  response.writeHead(statusCode, {
    ...extraHeaders,
    "Content-Type": contentType,
    "Content-Length": String(raw.length),
  });
  response.end(isHead ? undefined : raw);
}

export function writeCors(request: IncomingMessage, response: ServerResponse): boolean {
  const origin = request.headers.origin;
  if (!origin) {
    return true;
  }

  const host = request.headers.host;
  if (!host) {
    return false;
  }

  const requestOrigin = `http://${host}`;
  if (origin !== requestOrigin) {
    return false;
  }

  response.setHeader("Access-Control-Allow-Origin", origin);
  response.setHeader("Vary", "Origin");
  response.setHeader(
    "Access-Control-Allow-Headers",
    `Content-Type, Authorization, ${PAGE_STATE_HEADER}`,
  );
  response.setHeader("Access-Control-Expose-Headers", PAGE_VIEW_HEADER);
  response.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  return true;
}

export async function writeJson(
  request: IncomingMessage,
  response: ServerResponse,
  statusCode: number,
  payload: unknown,
): Promise<void> {
  writeCors(request, response);
  // A client can disconnect while its host command is preparing a large snapshot.
  if (response.destroyed) {
    return;
  }
  const raw = Buffer.from(JSON.stringify(payload === undefined ? null : payload), "utf8");
  await writeCompressedResponse(
    request,
    response,
    statusCode,
    "application/json; charset=utf-8",
    raw,
  );
}

export async function readJsonBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }

  if (chunks.length === 0) {
    return undefined;
  }

  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) {
    return undefined;
  }

  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new BadRequestError("Invalid JSON request body.");
  }
}

export function contentTypeForPath(filePath: string): string {
  switch (path.extname(filePath).toLowerCase()) {
    case ".css":
      return "text/css; charset=utf-8";
    case ".html":
      return "text/html; charset=utf-8";
    case ".js":
      return "text/javascript; charset=utf-8";
    case ".json":
      return "application/json; charset=utf-8";
    case ".png":
      return "image/png";
    case ".ico":
      return "image/x-icon";
    case ".svg":
      return "image/svg+xml";
    case ".woff2":
      return "font/woff2";
    default:
      return "application/octet-stream";
  }
}

export function formatHostForUrl(host: string): string {
  const trimmed = host.trim();
  if (trimmed === "0.0.0.0") {
    return "127.0.0.1";
  }
  if (trimmed === "::") {
    return "[::1]";
  }
  if (isIP(trimmed) === 6 && !trimmed.startsWith("[")) {
    return `[${trimmed}]`;
  }
  return trimmed;
}

export function extractHostnameFromHostHeader(hostHeader: string | undefined): string | undefined {
  if (!hostHeader) {
    return undefined;
  }
  const trimmed = hostHeader.trim();
  if (!trimmed) {
    return undefined;
  }
  try {
    const parsed = new URL(`http://${trimmed}`);
    return parsed.hostname;
  } catch {
    return undefined;
  }
}

/**
 * DNS rebinding protection: API requests only allow a Host header matching the configured
 * listen host or a loopback form.
 * When bound to 0.0.0.0 / ::, clients reach the service via any local IP, so the Host header
 * is an IP literal; a rebinding attack's Host must be an attacker domain (not an IP), so
 * allowing IP literals in that case does not weaken the protection.
 */
export function isAllowedRequestHostHeader(
  hostHeader: string | string[] | undefined,
  configuredHost: string,
): boolean {
  const raw = Array.isArray(hostHeader) ? hostHeader[0] : hostHeader;
  if (!raw) {
    return false;
  }

  let hostname: string;
  try {
    hostname = new URL(`http://${raw.trim()}`).hostname.toLowerCase();
  } catch {
    return false;
  }
  const bareHostname = hostname.replace(/^\[|\]$/gu, "");

  const configured = configuredHost.trim().toLowerCase();
  if (bareHostname === configured || hostname === configured) {
    return true;
  }
  if (bareHostname === "localhost" || bareHostname === "127.0.0.1" || bareHostname === "::1") {
    return true;
  }
  if ((configured === "0.0.0.0" || configured === "::") && isIP(bareHostname) !== 0) {
    return true;
  }
  return false;
}

/**
 * Returns true iff the HTTP request arrived directly from loopback (`127.0.0.1` / `::1`) without
 * reverse-proxy forwarding and with a loopback Host header. Used to gate loopback OAuth flows.
 */
export function isLoopbackHttpRequest(request: IncomingMessage): boolean {
  if (request.headers["x-forwarded-for"] || request.headers["forwarded"]) {
    return false;
  }
  const remoteAddress = request.socket?.remoteAddress?.trim().toLowerCase() ?? "";
  const remoteIsLoopback =
    remoteAddress === "127.0.0.1" ||
    remoteAddress === "::1" ||
    remoteAddress === "::ffff:127.0.0.1" ||
    remoteAddress.startsWith("127.") ||
    remoteAddress.startsWith("::ffff:127.");
  if (!remoteIsLoopback) {
    return false;
  }
  const hostHeader = request.headers.host;
  if (!hostHeader) {
    return true;
  }
  const hostname = extractHostnameFromHostHeader(hostHeader)?.toLowerCase();
  return (
    hostname === "127.0.0.1" ||
    hostname === "localhost" ||
    hostname === "::1" ||
    hostname === "[::1]"
  );
}

export function withHttpSandboxUrl<T>(payload: T, sandboxUrl: string | undefined): T {
  if (!sandboxUrl || !isJsonObject(payload)) {
    return payload;
  }
  if (typeof payload.sessionListRevision === "number") {
    return {
      ...payload,
      mcpAppSandboxUrl: sandboxUrl,
    } as T;
  }
  if (isJsonObject(payload.snapshot) && typeof payload.snapshot.sessionListRevision === "number") {
    return {
      ...payload,
      snapshot: {
        ...payload.snapshot,
        mcpAppSandboxUrl: sandboxUrl,
      },
    } as T;
  }
  return payload;
}
