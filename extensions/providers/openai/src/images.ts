import { downloadProviderMedia } from "@spiritagent/provider/presets/media-download";
import { type ProviderImageGenerationCapability } from "@spiritagent/image-generate/provider";
import type { ProviderGeneratedMediaItem, ProviderInstanceContext } from "@spiritagent/provider";
import { classifyHttpStatus, ProviderContractError } from "@spiritagent/provider";

export interface OpenAiImagesPresetOptions {
  baseUrl: string;
  apiKey?: string | (() => Promise<string | undefined>);
  headers?: Record<string, string>;
  fetch?: typeof globalThis.fetch;
  endpointPath?: string;
}

interface OpenAiImageResponseItem {
  b64_json?: string;
  url?: string;
  revised_prompt?: string;
}

function mimeTypeFromFormat(format: string | undefined): string {
  switch (format?.toLowerCase()) {
    case "jpeg":
    case "jpg":
      return "image/jpeg";
    case "webp":
      return "image/webp";
    default:
      return "image/png";
  }
}

/** Provider implementation for the JSON generation and multipart editing endpoints. */
export function createOpenAiImagesPreset(
  ctx: ProviderInstanceContext,
  options: OpenAiImagesPresetOptions,
): ProviderImageGenerationCapability {
  const effectiveFetch = options.fetch ?? ctx.fetch;

  return {
    async generate(request) {
      const apiKey = typeof options.apiKey === "function" ? await options.apiKey() : options.apiKey;
      const base = options.baseUrl.replace(/\/+$/u, "");
      const references = request.referenceImages ?? [];
      const endpointPath = references.length
        ? "/images/edits"
        : (options.endpointPath ?? "/images/generations");
      const url = `${base}${endpointPath.startsWith("/") ? endpointPath : `/${endpointPath}`}`;

      const body: Record<string, string | number> = {
        model: request.model,
        prompt: request.prompt,
        size: request.size ?? "1024x1024",
      };
      if (request.responseFormat) body.response_format = request.responseFormat;
      if (request.count !== undefined) body.n = request.count;
      if (request.outputFormat) body.output_format = request.outputFormat;

      const headers = new Headers(options.headers);
      if (apiKey) headers.set("authorization", `Bearer ${apiKey}`);
      let payloadBody: FormData | string;
      if (references.length) {
        // Let fetch set the multipart boundary. Never include host paths in the upload.
        headers.delete("content-type");
        const form = new FormData();
        for (const [key, value] of Object.entries(body)) form.set(key, String(value));
        for (const [index, ref] of references.entries()) {
          request.signal.throwIfAborted();
          const { bytes, mimeType } = await ctx.assets.read(ref);
          const blob = new Blob([Uint8Array.from(bytes)], { type: mimeType });
          form.append(
            references.length > 1 ? "image[]" : "image",
            blob,
            `source-${index + 1}.${mimeType.split("/")[1] || "png"}`,
          );
        }
        payloadBody = form;
      } else {
        headers.set("content-type", "application/json");
        payloadBody = JSON.stringify(body);
      }

      const response = await effectiveFetch(url, {
        method: "POST",
        redirect: "error",
        headers,
        body: payloadBody,
        signal: request.signal,
      });

      if (!response.ok) {
        const text = await response.text().catch(() => "");
        const { kind, retryable } = classifyHttpStatus(response.status);
        throw new ProviderContractError({
          kind,
          retryable,
          message: text.trim() || `Image generation failed with status ${response.status}.`,
          detail: { status: response.status },
        });
      }

      const payload = (await response.json()) as { data?: OpenAiImageResponseItem[] };
      const rawItems = Array.isArray(payload?.data) ? payload.data : [];
      const fallbackMime = mimeTypeFromFormat(request.outputFormat);
      const images: ProviderGeneratedMediaItem[] = [];

      for (const item of rawItems) {
        request.signal.throwIfAborted();
        if (!item || typeof item !== "object") continue;
        let bytes: Uint8Array;
        let mimeType = fallbackMime;

        if (typeof item.b64_json === "string" && item.b64_json.length > 0) {
          bytes = Buffer.from(item.b64_json, "base64");
        } else if (typeof item.url === "string" && item.url.length > 0) {
          ({ data: bytes, mediaType: mimeType } = await downloadProviderMedia({
            url: item.url,
            baseUrl: base,
            fetch: effectiveFetch,
            signal: request.signal,
            fallbackMimeType: fallbackMime,
          }));
        } else {
          continue;
        }

        if (!bytes.length || !mimeType.startsWith("image/")) {
          throw new ProviderContractError({
            kind: "server",
            retryable: false,
            message: "Expected a non-empty image.",
          });
        }
        const asset = await ctx.assets.save(bytes, mimeType);
        images.push({
          asset,
          ...(item.revised_prompt ? { revisedPrompt: item.revised_prompt } : {}),
        });
      }

      return { images };
    },
  };
}
