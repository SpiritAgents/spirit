import { lookup, type LookupAddress } from "node:dns";
import { request as httpRequest, type RequestOptions } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { Transform, type Readable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { createBrotliDecompress, createGunzip } from "node:zlib";

import {
  isLoopbackLinkPreviewHostname,
  isPublicLinkPreviewAddress,
} from "@spiritagent/api/link-preview";
import type { LinkPreviewDocument } from "@spiritagent/api/types";

const DEFAULT_TIMEOUT_MS = 8_000;
const DEFAULT_MAX_BYTES = 512 * 1024;
const DEFAULT_MAX_REDIRECTS = 5;
const DECOMPRESS_CHUNK_BYTES = 16 * 1024;
const COMPRESSED_WIRE_OVERHEAD_BYTES = 64 * 1024;
const HEAD_END_REGEX = /<\/head\s*>/iu;
const HEAD_PARTIAL_TAIL_REGEX = /<(?:\/(?:h(?:e(?:a(?:d\s*)?)?)?)?)?$/iu;

export type FetchLinkPreviewDocumentOptions = {
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  /** Test-only: local fixtures may explicitly opt into private and loopback addresses. */
  allowPrivateNetwork?: boolean;
};

function normalizePreviewUrl(
  raw: string,
  allowPrivateNetwork: boolean,
  allowLoopback: boolean,
): URL {
  const url = new URL(raw.trim());
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("Link previews only support HTTP(S) URLs.");
  }
  if (url.username || url.password) {
    throw new Error("Link preview URLs must not contain credentials.");
  }
  url.hash = "";
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  if (
    !allowPrivateNetwork &&
    !allowLoopback &&
    isIP(hostname) &&
    !isPublicLinkPreviewAddress(hostname)
  ) {
    throw new Error("Link preview target is not a public address.");
  }
  return url;
}

type LookupCallback = (
  error: NodeJS.ErrnoException | null,
  address: string | LookupAddress[],
  family?: number,
) => void;

function createSafeLookup(
  allowPrivateNetwork: boolean,
  allowLoopback: boolean,
): RequestOptions["lookup"] {
  return ((
    hostname: string,
    options: { family?: number; all?: boolean },
    callback: LookupCallback,
  ) => {
    lookup(
      hostname,
      { all: true, verbatim: true, family: options.family ?? 0 },
      (error, addresses) => {
        if (error) {
          callback(error, "", 0);
          return;
        }
        const selected = addresses[0];
        if (!selected) {
          callback(new Error("Link preview hostname did not resolve."), "", 0);
          return;
        }
        if (
          !allowPrivateNetwork &&
          addresses.some(({ address }) =>
            allowLoopback
              ? !isLoopbackLinkPreviewHostname(address)
              : !isPublicLinkPreviewAddress(address),
          )
        ) {
          callback(new Error("Link preview hostname resolves to a non-public address."), "", 0);
          return;
        }
        if (options.all) {
          callback(null, addresses);
          return;
        }
        callback(null, selected.address, selected.family);
      },
    );
  }) as RequestOptions["lookup"];
}

function openResponse(
  url: URL,
  options: FetchLinkPreviewDocumentOptions,
  allowLoopback: boolean,
): Promise<import("node:http").IncomingMessage> {
  return new Promise((resolve, reject) => {
    const request = (url.protocol === "https:" ? httpsRequest : httpRequest)(url, {
      method: "GET",
      agent: false,
      lookup: createSafeLookup(options.allowPrivateNetwork === true, allowLoopback),
      headers: {
        Accept: "text/html, application/xhtml+xml",
        "Accept-Encoding": "gzip, br",
        "User-Agent": "Spirit-Link-Preview",
      },
    });
    request.setTimeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, () => {
      request.destroy(new Error("Link preview request timed out."));
    });
    request.once("error", reject);
    request.once("response", resolve);
    request.end();
  });
}

function resolveContentEncoding(header: string | string[] | undefined): "identity" | "gzip" | "br" {
  const raw = Array.isArray(header) ? header.join(",") : (header ?? "");
  const tokens = raw
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);
  if (tokens.length === 0) {
    return "identity";
  }
  if (tokens.length > 1) {
    throw new Error("Link preview received unsupported content encoding.");
  }
  const encoding = tokens[0]!;
  if (encoding === "identity") {
    return "identity";
  }
  if (encoding === "gzip" || encoding === "x-gzip") {
    return "gzip";
  }
  if (encoding === "br") {
    return "br";
  }
  throw new Error("Link preview received unsupported content encoding.");
}

function createWireByteLimiter(maxWireBytes: number): Transform {
  let seen = 0;
  return new Transform({
    transform(chunk, _encoding, callback) {
      const length = Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(chunk);
      seen += length;
      if (seen > maxWireBytes) {
        callback(new Error("Link preview document exceeds the size limit."));
        return;
      }
      callback(null, chunk);
    },
  });
}

async function readLimitedHeadHtml(
  response: import("node:http").IncomingMessage,
  maxBytes: number,
): Promise<string> {
  let wireLimiter: Transform | undefined;
  let decompressor: Transform | undefined;
  let source: Readable = response;
  let abortedForHead = false;

  try {
    const encoding = resolveContentEncoding(response.headers["content-encoding"]);
    const chunkSize = Math.min(DECOMPRESS_CHUNK_BYTES, Math.max(64, maxBytes));
    const maxOutputLength = maxBytes + Math.min(DECOMPRESS_CHUNK_BYTES, Math.max(1024, maxBytes));

    if (encoding !== "identity") {
      wireLimiter = createWireByteLimiter(maxBytes + COMPRESSED_WIRE_OVERHEAD_BYTES);
      decompressor =
        encoding === "gzip"
          ? createGunzip({ chunkSize, maxOutputLength })
          : createBrotliDecompress({ chunkSize, maxOutputLength });
      const forwardError = (error: Error) => {
        if (!abortedForHead && decompressor && !decompressor.destroyed) {
          decompressor.destroy(error);
        }
      };
      response.on("error", forwardError);
      wireLimiter.on("error", forwardError);
      response.pipe(wireLimiter).pipe(decompressor);
      source = decompressor;
    }

    const decoder = new StringDecoder("utf8");
    const parts: string[] = [];
    let overlap = "";
    let decompressedBytes = 0;

    for await (const rawChunk of source) {
      const buffer = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
      const nextBytes = decompressedBytes + buffer.length;
      const decoded = decoder.write(buffer);
      const searchWindow = overlap + decoded;
      const headEnd = HEAD_END_REGEX.exec(searchWindow);

      if (headEnd) {
        const cutInDecoded = headEnd.index + headEnd[0].length - overlap.length;
        parts.push(cutInDecoded > 0 ? decoded.slice(0, cutInDecoded) : "");
        const headHtml = parts.join("");
        if (Buffer.byteLength(headHtml, "utf8") > maxBytes) {
          throw new Error("Link preview document exceeds the size limit.");
        }
        abortedForHead = true;
        return headHtml;
      }

      if (nextBytes > maxBytes) {
        throw new Error("Link preview document exceeds the size limit.");
      }
      decompressedBytes = nextBytes;
      parts.push(decoded);
      const partialTail = HEAD_PARTIAL_TAIL_REGEX.exec(searchWindow);
      overlap = partialTail ? partialTail[0] : "";
    }

    const trailing = decoder.end();
    if (trailing) {
      const searchWindow = overlap + trailing;
      const headEnd = HEAD_END_REGEX.exec(searchWindow);
      if (headEnd) {
        const cutInTrailing = headEnd.index + headEnd[0].length - overlap.length;
        parts.push(cutInTrailing > 0 ? trailing.slice(0, cutInTrailing) : "");
        const headHtml = parts.join("");
        if (Buffer.byteLength(headHtml, "utf8") > maxBytes) {
          throw new Error("Link preview document exceeds the size limit.");
        }
        return headHtml;
      }
      parts.push(trailing);
    }
    return parts.join("");
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error as { code?: unknown }).code === "ERR_BUFFER_TOO_LARGE"
    ) {
      throw new Error("Link preview document exceeds the size limit.");
    }
    throw error;
  } finally {
    if (decompressor) {
      decompressor.on("error", () => {});
      if (!decompressor.destroyed) {
        decompressor.destroy();
      }
    }
    if (wireLimiter) {
      wireLimiter.on("error", () => {});
      if (!wireLimiter.destroyed) {
        wireLimiter.destroy();
      }
    }
    response.on("error", () => {});
    if (!response.destroyed) {
      response.destroy();
    }
  }
}

export async function fetchLinkPreviewDocument(
  rawUrl: string,
  options: FetchLinkPreviewDocumentOptions = {},
): Promise<LinkPreviewDocument> {
  const allowPrivateNetwork = options.allowPrivateNetwork === true;
  const initialUrl = new URL(rawUrl.trim());
  const loopbackOrigin = isLoopbackLinkPreviewHostname(initialUrl.hostname)
    ? initialUrl.origin
    : null;
  const originalUrl = normalizePreviewUrl(rawUrl, allowPrivateNetwork, loopbackOrigin !== null);
  let currentUrl = originalUrl;
  const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;

  for (let redirects = 0; redirects <= maxRedirects; redirects += 1) {
    const allowLoopback = currentUrl.origin === loopbackOrigin;
    const response = await openResponse(currentUrl, options, allowLoopback);
    const status = response.statusCode ?? 0;
    if (status >= 300 && status < 400) {
      const location = response.headers.location;
      response.destroy();
      if (!location) throw new Error("Link preview redirect is missing a location.");
      if (redirects === maxRedirects) {
        throw new Error("Link preview exceeded the redirect limit.");
      }
      const nextUrl = new URL(location, currentUrl);
      currentUrl = normalizePreviewUrl(
        nextUrl.toString(),
        allowPrivateNetwork,
        nextUrl.origin === loopbackOrigin,
      );
      continue;
    }

    const contentType = (response.headers["content-type"] ?? "").split(";", 1)[0]!.toLowerCase();
    if (status < 200 || status >= 300) {
      response.destroy();
      throw new Error(`Link preview request failed with status ${status}.`);
    }
    if (contentType !== "text/html" && contentType !== "application/xhtml+xml") {
      response.destroy();
      throw new Error("Link preview target is not an HTML document.");
    }

    const headHtml = await readLimitedHeadHtml(response, options.maxBytes ?? DEFAULT_MAX_BYTES);
    return {
      url: originalUrl.toString(),
      finalUrl: currentUrl.toString(),
      headHtml,
    };
  }
  throw new Error("Link preview exceeded the redirect limit.");
}
