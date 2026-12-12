import { randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

import type { HostToolExecutionOutput } from "@spiritagent/api/tools";
import {
  detectSupportedImageFile,
  hasSupportedImageExtension,
} from "@spiritagent/workspace/image-file-support";

import { createImageToolOutput, imageExtensionForMediaType } from "./media-tools.js";
import { createHostToolTextOutput, type ToolServiceContext } from "./tool-service-context.js";
import {
  convertFetchedPageToToolText,
  fetchValidatedWebResponse,
  readResponseBodyWithLimit,
  WEB_FETCH_ACCEPT_HEADER,
  WEB_FETCH_MAX_IMAGE_BYTES,
  WEB_FETCH_MAX_TEXT_BYTES,
  WEB_FETCH_TIMEOUT_MS,
  WEB_FETCH_USER_AGENT,
} from "./web-fetch/index.js";
import { normalizeMimeType } from "./web-fetch/resolve-url.js";

const WEB_FETCH_IMAGE_CACHE_DIR = "tool-web-fetch-images";
export const WEB_FETCH_IMAGE_RETENTION_MS = 24 * 60 * 60 * 1000;
export const WEB_FETCH_IMAGE_CACHE_MAX_FILES = 128;

export async function executeWebFetch(
  ctx: Pick<
    ToolServiceContext,
    "spiritDataDir" | "getModelCompatibilityProfile" | "webFetchLookup" | "webFetchImpl"
  >,
  url: string,
): Promise<HostToolExecutionOutput> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), WEB_FETCH_TIMEOUT_MS);
  try {
    const { response, initialUrl, finalUrl } = await fetchValidatedWebResponse(url, {
      signal: controller.signal,
      headers: {
        "User-Agent": WEB_FETCH_USER_AGENT,
        Accept: WEB_FETCH_ACCEPT_HEADER,
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
      },
      ...(ctx.webFetchLookup !== undefined ? { lookup: ctx.webFetchLookup } : {}),
      ...(ctx.webFetchImpl !== undefined ? { fetchImpl: ctx.webFetchImpl } : {}),
    });
    const status = response.status;
    const contentType = response.headers.get("content-type") ?? "unknown";
    const imageExtension = inferSupportedImageExtensionFromWebResponse(finalUrl, contentType);
    const normalizedMimeType = normalizeMimeType(contentType);

    if (imageExtension || normalizedMimeType.startsWith("image/")) {
      if (!imageExtension) {
        void response.body?.cancel().catch(() => {});
        throw new Error(`Unsupported image response from web fetch: ${contentType}`);
      }

      const imageBytes = await readResponseBodyWithLimit(
        response,
        WEB_FETCH_MAX_IMAGE_BYTES,
        controller,
      );
      const bytes = Buffer.from(imageBytes.buffer, imageBytes.byteOffset, imageBytes.byteLength);
      const image = detectSupportedImageFile(`web-fetch${imageExtension}`, bytes);
      if (!image) {
        throw new Error(`Web image validation failed: ${finalUrl}`);
      }

      const cachedImagePath = await persistWebFetchedImage(
        ctx.spiritDataDir,
        bytes,
        imageExtension,
      );
      return createImageToolOutput(ctx, cachedImagePath, cachedImagePath, image.mimeType, {
        url: initialUrl,
        finalUrl,
        status,
        contentType,
      });
    }

    const bodyBytes = await readResponseBodyWithLimit(
      response,
      WEB_FETCH_MAX_TEXT_BYTES,
      controller,
    );
    const raw = new TextDecoder().decode(bodyBytes);
    return createHostToolTextOutput(
      convertFetchedPageToToolText({
        url: initialUrl,
        finalUrl,
        status,
        contentType,
        raw,
      }),
    );
  } finally {
    clearTimeout(timeout);
  }
}

async function persistWebFetchedImage(
  spiritDataDir: string,
  bytes: Uint8Array,
  extension: string,
): Promise<string> {
  const cacheDir = path.join(spiritDataDir, WEB_FETCH_IMAGE_CACHE_DIR);
  await mkdir(cacheDir, { recursive: true });

  const filePath = path.join(cacheDir, `${Date.now()}-${randomUUID()}${extension}`);
  await writeFile(filePath, bytes);
  await prunePersistedWebFetchedImages(cacheDir);
  return filePath;
}

export async function prunePersistedWebFetchedImages(cacheDir: string): Promise<void> {
  try {
    const entries = await readdir(cacheDir);
    const now = Date.now();
    const retained: Array<{ path: string; mtimeMs: number }> = [];

    for (const entry of entries) {
      const filePath = path.join(cacheDir, entry);
      try {
        const metadata = await lstat(filePath);
        if (!metadata.isFile()) {
          continue;
        }

        if (now - metadata.mtimeMs > WEB_FETCH_IMAGE_RETENTION_MS) {
          await unlink(filePath);
          continue;
        }

        retained.push({ path: filePath, mtimeMs: metadata.mtimeMs });
      } catch {
        // Cleanup failure must not affect this tool result.
      }
    }

    retained.sort((left, right) => right.mtimeMs - left.mtimeMs);
    for (const stale of retained.slice(WEB_FETCH_IMAGE_CACHE_MAX_FILES)) {
      try {
        await unlink(stale.path);
      } catch {
        // Cleanup failure must not affect this tool result.
      }
    }
  } catch {
    // Cleanup failure must not affect this tool result.
  }
}

export function inferSupportedImageExtensionFromWebResponse(
  finalUrl: string,
  contentType: string,
): string | undefined {
  const fromMimeType = imageExtensionForMediaType(normalizeMimeType(contentType));
  if (fromMimeType) {
    return fromMimeType;
  }

  try {
    const extension = path.extname(new URL(finalUrl).pathname).toLowerCase();
    return hasSupportedImageExtension(`file${extension}`) ? extension : undefined;
  } catch {
    return undefined;
  }
}
