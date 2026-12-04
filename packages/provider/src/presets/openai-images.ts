import type {
  ProviderGeneratedMediaItem,
  ProviderImageGenerationCapability,
  ProviderInstanceContext,
} from "../contract.js";
import { classifyHttpStatus, ProviderContractError } from "../error.js";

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

/** Creates an opt-in standard OpenAI `/images/generations` image-generation capability. */
export function createOpenAiImagesPreset(
  ctx: ProviderInstanceContext,
  options: OpenAiImagesPresetOptions,
): ProviderImageGenerationCapability {
  const effectiveFetch = options.fetch ?? ctx.fetch;
  const endpointPath = options.endpointPath ?? "/images/generations";

  return {
    async generate(request) {
      const apiKey = typeof options.apiKey === "function" ? await options.apiKey() : options.apiKey;
      const base = options.baseUrl.replace(/\/+$/u, "");
      const url = `${base}${endpointPath.startsWith("/") ? endpointPath : `/${endpointPath}`}`;

      const body: Record<string, unknown> = {
        model: request.model,
        prompt: request.prompt,
      };
      if (request.size) body.size = request.size;
      if (request.count !== undefined) body.n = request.count;
      if (request.outputFormat) body.output_format = request.outputFormat;

      const headers: Record<string, string> = {
        "content-type": "application/json",
        ...options.headers,
      };
      if (apiKey) {
        headers.authorization = `Bearer ${apiKey}`;
      }

      const response = await effectiveFetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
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
      const rawItems = Array.isArray(payload.data) ? payload.data : [];
      const fallbackMime = mimeTypeFromFormat(request.outputFormat);
      const images: ProviderGeneratedMediaItem[] = [];

      for (const item of rawItems) {
        let bytes: Uint8Array;
        let mimeType = fallbackMime;

        if (typeof item.b64_json === "string" && item.b64_json.length > 0) {
          bytes = Buffer.from(item.b64_json, "base64");
        } else if (typeof item.url === "string" && item.url.length > 0) {
          const mediaRes = await effectiveFetch(item.url, { signal: request.signal });
          if (!mediaRes.ok) {
            throw new ProviderContractError({
              kind: "network",
              retryable: true,
              message: `Failed to download generated image (${mediaRes.status}).`,
              detail: { status: mediaRes.status },
            });
          }
          mimeType = mediaRes.headers.get("content-type")?.split(";")[0]?.trim() || fallbackMime;
          bytes = new Uint8Array(await mediaRes.arrayBuffer());
        } else {
          continue;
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
