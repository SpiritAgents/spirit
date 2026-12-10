import { lookup as dnsLookup } from "node:dns/promises";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP, type LookupFunction } from "node:net";
import type { Readable } from "node:stream";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import { WEB_FETCH_MAX_REDIRECTS } from "./constants.js";

export type WebFetchDnsLookup = (
  hostname: string,
) => Promise<ReadonlyArray<{ address: string; family: number }>>;

export interface PinnedAddress {
  address: string;
  family: 4 | 6;
}

export interface FetchValidatedWebResponseOptions {
  signal?: AbortSignal;
  headers?: HeadersInit;
  lookup?: WebFetchDnsLookup;
  maxRedirects?: number;
  fetchImpl?: typeof fetch;
}

export interface ValidatedWebFetchResult {
  response: Response;
  initialUrl: string;
  finalUrl: string;
}

const REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308]);
const NULL_BODY_STATUS_CODES = new Set([101, 204, 205, 304]);

const CROSS_ORIGIN_STRIPPED_HEADERS = ["authorization", "proxy-authorization", "cookie"] as const;

const BLOCKED_EXACT_HOSTNAMES = new Set(["localhost", "metadata.goog", "instance-data"]);

const BLOCKED_HOSTNAME_SUFFIXES = [
  ".localhost",
  ".local",
  ".internal",
  ".home.arpa",
  ".metadata.goog",
  ".instance-data",
];

const STRICT_IPV4_OCTET_PATTERN = /^(?:0|[1-9][0-9]{0,2})$/u;
const IPV6_HEXTET_PATTERN = /^[0-9a-fA-F]{1,4}$/u;
const STRICT_NON_NEGATIVE_INTEGER_PATTERN = /^\d+$/u;

const defaultWebFetchDnsLookup: WebFetchDnsLookup = async (hostname) => {
  return await dnsLookup(hostname, { all: true, verbatim: true });
};

function parseIpv4ToUint32(input: string): number | undefined {
  const parts = input.split(".");
  if (parts.length !== 4) {
    return undefined;
  }

  let value = 0;
  for (const part of parts) {
    if (!STRICT_IPV4_OCTET_PATTERN.test(part)) {
      return undefined;
    }
    const octet = Number.parseInt(part, 10);
    if (octet < 0 || octet > 255) {
      return undefined;
    }
    value = ((value << 8) | octet) >>> 0;
  }
  return value;
}

function isPublicIpv4Uint32(addr: number): boolean {
  const a = (addr >>> 24) & 0xff;
  const b = (addr >>> 16) & 0xff;
  const c = (addr >>> 8) & 0xff;

  // 0.0.0.0/8 (this network)
  if (a === 0) {
    return false;
  }
  // 10.0.0.0/8 (RFC 1918 private)
  if (a === 10) {
    return false;
  }
  // 100.64.0.0/10 (RFC 6598 CGNAT / shared address space)
  if (a === 100 && b >= 64 && b <= 127) {
    return false;
  }
  // 127.0.0.0/8 (loopback)
  if (a === 127) {
    return false;
  }
  // 169.254.0.0/16 (link-local / cloud metadata)
  if (a === 169 && b === 254) {
    return false;
  }
  // 172.16.0.0/12 (RFC 1918 private)
  if (a === 172 && b >= 16 && b <= 31) {
    return false;
  }
  // 192.0.0.0/24 (IETF protocol assignments)
  if (a === 192 && b === 0 && c === 0) {
    return false;
  }
  // 192.0.2.0/24 (TEST-NET-1)
  if (a === 192 && b === 0 && c === 2) {
    return false;
  }
  // 192.168.0.0/16 (RFC 1918 private)
  if (a === 192 && b === 168) {
    return false;
  }
  // 198.18.0.0/15 (benchmarking)
  if (a === 198 && (b === 18 || b === 19)) {
    return false;
  }
  // 198.51.100.0/24 (TEST-NET-2)
  if (a === 198 && b === 51 && c === 100) {
    return false;
  }
  // 203.0.113.0/24 (TEST-NET-3)
  if (a === 203 && b === 0 && c === 113) {
    return false;
  }
  // 224.0.0.0/4 (multicast) and 240.0.0.0/4 (reserved / broadcast)
  if (a >= 224) {
    return false;
  }
  return true;
}

function parseHextetGroup(group: string, allowTrailingIpv4: boolean): number[] | undefined {
  if (group === "") {
    return [];
  }

  const tokens = group.split(":");
  const hextets: number[] = [];

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token === undefined || token === "") {
      return undefined;
    }

    if (token.includes(".")) {
      if (!allowTrailingIpv4 || index !== tokens.length - 1) {
        return undefined;
      }
      const ipv4 = parseIpv4ToUint32(token);
      if (ipv4 === undefined) {
        return undefined;
      }
      hextets.push((ipv4 >>> 16) & 0xffff, ipv4 & 0xffff);
      continue;
    }

    if (!IPV6_HEXTET_PATTERN.test(token)) {
      return undefined;
    }
    hextets.push(Number.parseInt(token, 16));
  }

  return hextets;
}

type Ipv6Hextets = readonly [number, number, number, number, number, number, number, number];

function parseIpv6ToHextets(input: string): Ipv6Hextets | undefined {
  // Reject RFC 4007 zone identifiers because they are interface-scoped rather than globally routed.
  if (input.includes("%") || input.length === 0 || !input.includes(":")) {
    return undefined;
  }

  const doubleColonParts = input.split("::");
  if (doubleColonParts.length > 2) {
    return undefined;
  }

  let hextets: number[];
  if (doubleColonParts.length === 1) {
    const parsed = parseHextetGroup(doubleColonParts[0] ?? "", true);
    if (!parsed || parsed.length !== 8) {
      return undefined;
    }
    hextets = parsed;
  } else {
    const left = parseHextetGroup(doubleColonParts[0] ?? "", false);
    const right = parseHextetGroup(doubleColonParts[1] ?? "", true);
    if (!left || !right || left.length + right.length > 7) {
      return undefined;
    }
    const zeroCount = 8 - left.length - right.length;
    hextets = [...left, ...Array.from({ length: zeroCount }, () => 0), ...right];
  }

  return [
    hextets[0]!,
    hextets[1]!,
    hextets[2]!,
    hextets[3]!,
    hextets[4]!,
    hextets[5]!,
    hextets[6]!,
    hextets[7]!,
  ];
}

function combineHextetsToIpv4Uint32(high: number, low: number): number {
  return ((high << 16) | low) >>> 0;
}

function isPublicIpv6Hextets(hextets: Ipv6Hextets): boolean {
  const [h0, h1, h2, h3, h4, h5, h6, h7] = hextets;

  // ::/128 (unspecified) and ::1/128 (loopback)
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) {
    if (h6 === 0 && (h7 === 0 || h7 === 1)) {
      return false;
    }
    // ::/96 (IPv4-compatible IPv6, excluding :: and ::1): require embedded IPv4 to be public
    return isPublicIpv4Uint32(combineHextetsToIpv4Uint32(h6, h7));
  }

  // ::ffff:0:0/96 (IPv4-mapped IPv6): require embedded IPv4 to be public
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0xffff) {
    return isPublicIpv4Uint32(combineHextetsToIpv4Uint32(h6, h7));
  }

  // ::ffff:0:0:0/96 (RFC 2765 IPv4-translated): require embedded IPv4 to be public
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0xffff && h5 === 0) {
    return isPublicIpv4Uint32(combineHextetsToIpv4Uint32(h6, h7));
  }

  // 64:ff9b::/96 (RFC 6052 NAT64 well-known prefix): require embedded IPv4 to be public
  if (h0 === 0x0064 && h1 === 0xff9b && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) {
    return isPublicIpv4Uint32(combineHextetsToIpv4Uint32(h6, h7));
  }

  // Allowlist: only global unicast 2000::/3 is permitted beyond the validated IPv4-embedded prefixes above.
  if ((h0 & 0xe000) !== 0x2000) {
    return false;
  }

  // 2001::/32 (Teredo)
  if (h0 === 0x2001 && h1 === 0x0000) {
    return false;
  }

  // 2001:2::/48 (RFC 5180 benchmarking)
  if (h0 === 0x2001 && h1 === 0x0002 && h2 === 0x0000) {
    return false;
  }

  // 2001:10::/28 (RFC 4843 ORCHID)
  if (h0 === 0x2001 && (h1 & 0xfff0) === 0x0010) {
    return false;
  }

  // 2001:20::/28 (RFC 7343 ORCHIDv2)
  if (h0 === 0x2001 && (h1 & 0xfff0) === 0x0020) {
    return false;
  }

  // 2001:db8::/32 (RFC 3849 documentation)
  if (h0 === 0x2001 && h1 === 0x0db8) {
    return false;
  }

  // 3fff::/20 (RFC 9637 documentation)
  if (h0 === 0x3fff && (h1 & 0xf000) === 0x0000) {
    return false;
  }

  // 2002::/16 (6to4): require embedded IPv4 (bits 16..47) to be public
  if (h0 === 0x2002 && !isPublicIpv4Uint32(combineHextetsToIpv4Uint32(h1, h2))) {
    return false;
  }

  // ISATAP (RFC 5214): require embedded IPv4 in ::0000:5efe:w.x.y.z / ::0200:5efe:w.x.y.z to be public
  if ((h4 & 0xfdff) === 0 && h5 === 0x5efe) {
    return isPublicIpv4Uint32(combineHextetsToIpv4Uint32(h6, h7));
  }

  return true;
}

export function isPublicIpAddress(ip: string): boolean {
  if (ip.length === 0 || ip !== ip.trim()) {
    return false;
  }

  if (ip.includes(":")) {
    const hextets = parseIpv6ToHextets(ip);
    return hextets !== undefined && isPublicIpv6Hextets(hextets);
  }

  const ipv4 = parseIpv4ToUint32(ip);
  return ipv4 !== undefined && isPublicIpv4Uint32(ipv4);
}

function isBlockedHostname(host: string): boolean {
  if (BLOCKED_EXACT_HOSTNAMES.has(host)) {
    return true;
  }
  return BLOCKED_HOSTNAME_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

function extractRawUrlHostname(hostname: string): string {
  const lower = hostname.toLowerCase();
  if (lower.startsWith("[") && lower.endsWith("]")) {
    return lower.slice(1, -1);
  }
  return lower;
}

async function resolveDnsWithSignal(
  resolveDns: WebFetchDnsLookup,
  hostname: string,
  signal?: AbortSignal,
): Promise<ReadonlyArray<{ address: string; family: number }>> {
  signal?.throwIfAborted();
  const lookupPromise = resolveDns(hostname);
  if (!signal) {
    return await lookupPromise;
  }

  // Prevent unhandled rejections if the DNS promise settles after abort wins the race.
  lookupPromise.catch(() => {});
  signal.throwIfAborted();

  let onAbort: (() => void) | undefined;
  const abortPromise = new Promise<never>((_resolve, reject) => {
    onAbort = () => {
      try {
        signal.throwIfAborted();
      } catch (reason) {
        reject(reason);
      }
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });

  try {
    return await Promise.race([lookupPromise, abortPromise]);
  } finally {
    if (onAbort) {
      signal.removeEventListener("abort", onAbort);
    }
  }
}

interface ValidatedWebFetchTarget {
  url: URL;
  addresses: ReadonlyArray<PinnedAddress>;
}

async function resolveAndValidateWebFetchTarget(
  rawUrl: string,
  lookup?: WebFetchDnsLookup,
  signal?: AbortSignal,
): Promise<ValidatedWebFetchTarget> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(`Invalid URL: ${rawUrl}`);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      `web_fetch only supports http/https; got scheme: ${parsed.protocol.replace(":", "")}`,
    );
  }

  if (parsed.username !== "" || parsed.password !== "") {
    throw new Error("web_fetch blocked URL with embedded credentials");
  }

  const rawHost = extractRawUrlHostname(parsed.hostname);
  if (!rawHost || rawHost.startsWith(".") || rawHost.includes("..")) {
    throw new Error(`Invalid URL hostname: ${rawUrl}`);
  }

  const normalizedHost = rawHost.endsWith(".") ? rawHost.slice(0, -1) : rawHost;

  if (isBlockedHostname(normalizedHost)) {
    throw new Error(`web_fetch blocked local or internal hostname: ${normalizedHost}`);
  }

  const literalFamily = isIP(normalizedHost);
  if (literalFamily !== 0) {
    if (!isPublicIpAddress(normalizedHost)) {
      throw new Error(`web_fetch blocked non-public IP address: ${normalizedHost}`);
    }
    return {
      url: parsed,
      addresses: [{ address: normalizedHost, family: literalFamily === 6 ? 6 : 4 }],
    };
  }

  const resolveDns = lookup ?? defaultWebFetchDnsLookup;
  let records: ReadonlyArray<{ address: string; family: number }>;
  try {
    records = await resolveDnsWithSignal(resolveDns, rawHost, signal);
  } catch (error) {
    signal?.throwIfAborted();
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`web_fetch DNS resolution failed for ${rawHost}: ${reason}`, { cause: error });
  }

  if (records.length === 0) {
    throw new Error(`web_fetch DNS resolution returned no addresses for ${rawHost}`);
  }

  const pinnedAddresses: PinnedAddress[] = [];
  for (const record of records) {
    if (!isPublicIpAddress(record.address)) {
      throw new Error(
        `web_fetch blocked hostname ${rawHost} resolving to non-public IP address: ${record.address}`,
      );
    }
    const family = isIP(record.address) === 6 ? 6 : 4;
    pinnedAddresses.push({ address: record.address, family });
  }

  return {
    url: parsed,
    addresses: pinnedAddresses,
  };
}

export async function validateWebFetchTarget(
  rawUrl: string,
  lookup?: WebFetchDnsLookup,
  signal?: AbortSignal,
): Promise<URL> {
  const validated = await resolveAndValidateWebFetchTarget(rawUrl, lookup, signal);
  return validated.url;
}

/**
 * Performs an HTTP/HTTPS GET pinned strictly to the pre-validated IP address(es),
 * preventing connect-time DNS rebinding while preserving the original Host header
 * and TLS SNI / certificate hostname verification.
 */
export async function fetchWithPinnedAddresses(
  url: URL,
  addresses: ReadonlyArray<PinnedAddress>,
  init: { signal?: AbortSignal; headers?: HeadersInit } = {},
): Promise<Response> {
  if (addresses.length === 0) {
    throw new Error("web_fetch requires at least one validated IP address");
  }
  init.signal?.throwIfAborted();

  const requestHeaders: Record<string, string> = {};
  if (init.headers !== undefined) {
    const normalized = new Headers(init.headers);
    normalized.forEach((value, key) => {
      requestHeaders[key] = value;
    });
  }
  if (!("accept-encoding" in requestHeaders)) {
    requestHeaders["accept-encoding"] = "gzip, deflate, br";
  }

  const unbracketedHost = extractRawUrlHostname(url.hostname);
  const pinnedLookup: LookupFunction = (_hostname, lookupOptions, callback) => {
    if (lookupOptions.all) {
      callback(
        null,
        addresses.map((entry) => ({ address: entry.address, family: entry.family })),
      );
      return;
    }
    const first = addresses[0]!;
    callback(null, first.address, first.family);
  };

  const isHttps = url.protocol === "https:";
  const pathWithQuery = `${url.pathname}${url.search}`;

  return await new Promise<Response>((resolve, reject) => {
    const req = isHttps
      ? httpsRequest({
          hostname: unbracketedHost,
          ...(url.port !== "" ? { port: Number.parseInt(url.port, 10) } : {}),
          path: pathWithQuery,
          method: "GET",
          headers: requestHeaders,
          agent: false,
          lookup: pinnedLookup,
          ...(isIP(unbracketedHost) === 0 ? { servername: unbracketedHost } : {}),
          ...(init.signal !== undefined ? { signal: init.signal } : {}),
        })
      : httpRequest({
          hostname: unbracketedHost,
          ...(url.port !== "" ? { port: Number.parseInt(url.port, 10) } : {}),
          path: pathWithQuery,
          method: "GET",
          headers: requestHeaders,
          agent: false,
          lookup: pinnedLookup,
          ...(init.signal !== undefined ? { signal: init.signal } : {}),
        });

    let settled = false;
    req.once("error", (error) => {
      if (!settled) {
        settled = true;
        reject(error);
      }
    });

    req.once("response", (res: IncomingMessage) => {
      if (settled) {
        res.destroy();
        return;
      }
      settled = true;

      const status = res.statusCode ?? 200;
      const statusText = res.statusMessage ?? "";
      const responseHeaders = new Headers();
      for (const [key, value] of Object.entries(res.headers)) {
        if (value === undefined) {
          continue;
        }
        if (Array.isArray(value)) {
          for (const item of value) {
            responseHeaders.append(key, item);
          }
        } else {
          responseHeaders.set(key, value);
        }
      }

      if (NULL_BODY_STATUS_CODES.has(status)) {
        res.resume();
        resolve(new Response(null, { status, statusText, headers: responseHeaders }));
        return;
      }

      let bodyStream: Readable = res;
      if (!REDIRECT_STATUS_CODES.has(status)) {
        const encoding = responseHeaders.get("content-encoding")?.trim().toLowerCase();
        if (encoding === "gzip" || encoding === "x-gzip") {
          const gunzip = createGunzip();
          res.pipe(gunzip);
          bodyStream = gunzip;
          responseHeaders.delete("content-encoding");
          responseHeaders.delete("content-length");
        } else if (encoding === "deflate") {
          const inflate = createInflate();
          res.pipe(inflate);
          bodyStream = inflate;
          responseHeaders.delete("content-encoding");
          responseHeaders.delete("content-length");
        } else if (encoding === "br") {
          const brotli = createBrotliDecompress();
          res.pipe(brotli);
          bodyStream = brotli;
          responseHeaders.delete("content-encoding");
          responseHeaders.delete("content-length");
        }
      }

      const webStream = new ReadableStream<Uint8Array>({
        start(controller) {
          let closed = false;
          const onData = (chunk: Buffer | Uint8Array | string) => {
            if (closed) {
              return;
            }
            const bytes =
              typeof chunk === "string"
                ? Buffer.from(chunk, "utf8")
                : new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
            controller.enqueue(bytes);
            if ((controller.desiredSize ?? 0) <= 0) {
              bodyStream.pause();
            }
          };
          const onEnd = () => {
            if (closed) {
              return;
            }
            closed = true;
            controller.close();
          };
          const onError = (error: Error) => {
            if (closed) {
              return;
            }
            closed = true;
            controller.error(error);
          };
          bodyStream.on("data", onData);
          bodyStream.once("end", onEnd);
          bodyStream.once("error", onError);
          res.once("aborted", () => {
            onError(new Error("web_fetch response stream aborted prematurely"));
          });
          if (bodyStream !== res) {
            res.once("error", onError);
          }
        },
        pull() {
          bodyStream.resume();
        },
        cancel() {
          if (bodyStream !== res) {
            bodyStream.destroy();
          }
          res.destroy();
          req.destroy();
        },
      });

      resolve(new Response(webStream, { status, statusText, headers: responseHeaders }));
    });

    req.end();
  });
}

export async function fetchValidatedWebResponse(
  rawUrl: string,
  options: FetchValidatedWebResponseOptions = {},
): Promise<ValidatedWebFetchResult> {
  const maxRedirects = options.maxRedirects ?? WEB_FETCH_MAX_REDIRECTS;
  if (!Number.isInteger(maxRedirects) || maxRedirects < 0) {
    throw new Error(`Invalid maxRedirects limit: ${maxRedirects}`);
  }

  let activeHeaders: HeadersInit | undefined = options.headers;

  let currentTarget = await resolveAndValidateWebFetchTarget(
    rawUrl,
    options.lookup,
    options.signal,
  );
  const initialUrl = currentTarget.url.toString();

  for (let redirects = 0; ; redirects += 1) {
    const requestInit = {
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
      ...(activeHeaders !== undefined ? { headers: activeHeaders } : {}),
    };
    const response = options.fetchImpl
      ? await options.fetchImpl(currentTarget.url.toString(), {
          redirect: "manual",
          ...requestInit,
        })
      : await fetchWithPinnedAddresses(currentTarget.url, currentTarget.addresses, requestInit);

    if (!REDIRECT_STATUS_CODES.has(response.status)) {
      return {
        response,
        initialUrl,
        finalUrl: currentTarget.url.toString(),
      };
    }

    const location = response.headers.get("location")?.trim();
    void response.body?.cancel().catch(() => {});

    if (!location) {
      throw new Error(
        `web_fetch received redirect status ${response.status} without a Location header`,
      );
    }

    if (redirects >= maxRedirects) {
      throw new Error(`web_fetch exceeded maximum redirect limit (${maxRedirects})`);
    }

    let nextUrl: URL;
    try {
      nextUrl = new URL(location, currentTarget.url);
    } catch {
      throw new Error(`web_fetch received invalid redirect Location: ${location}`);
    }

    const validatedNextTarget = await resolveAndValidateWebFetchTarget(
      nextUrl.toString(),
      options.lookup,
      options.signal,
    );
    if (
      validatedNextTarget.url.origin !== currentTarget.url.origin &&
      activeHeaders !== undefined
    ) {
      const sanitizedHeaders = new Headers(activeHeaders);
      for (const headerName of CROSS_ORIGIN_STRIPPED_HEADERS) {
        sanitizedHeaders.delete(headerName);
      }
      activeHeaders = sanitizedHeaders;
    }
    currentTarget = validatedNextTarget;
  }
}

export async function readResponseBodyWithLimit(
  response: Response,
  maxBytes: number,
  abortController?: AbortController,
): Promise<Uint8Array> {
  if (!Number.isFinite(maxBytes) || maxBytes < 0) {
    throw new Error(`Invalid maxBytes limit: ${maxBytes}`);
  }

  const contentLengthHeader = response.headers.get("content-length");
  if (contentLengthHeader !== null) {
    const trimmedLength = contentLengthHeader.trim();
    if (STRICT_NON_NEGATIVE_INTEGER_PATTERN.test(trimmedLength)) {
      const declaredBytes = Number.parseInt(trimmedLength, 10);
      if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
        void response.body?.cancel().catch(() => {});
        abortController?.abort();
        throw new Error(
          `web_fetch response size (${declaredBytes} bytes) exceeds maximum limit (${maxBytes} bytes)`,
        );
      }
    }
  }

  if (!response.body) {
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > maxBytes) {
      abortController?.abort();
      throw new Error(
        `web_fetch response size (${buffer.byteLength} bytes) exceeds maximum limit (${maxBytes} bytes)`,
      );
    }
    return new Uint8Array(buffer);
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (!value || value.byteLength === 0) {
        continue;
      }
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        abortController?.abort();
        throw new Error(`web_fetch response size exceeds maximum limit (${maxBytes} bytes)`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  if (chunks.length === 0) {
    return new Uint8Array(0);
  }
  if (chunks.length === 1) {
    return chunks[0]!;
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}
