import { createXai, type XaiImageModelOptions } from "@ai-sdk/xai";
import { APICallError, generateImage } from "ai";

import {
  classifyHttpStatus,
  ProviderContractError,
  type ProviderGeneratedMediaItem,
  type ProviderImageGenerationCapability,
  type ProviderInstanceContext,
} from "@spiritagent/provider";

const XAI_SUPPORTED_ASPECT_RATIOS: ReadonlyArray<{ token: string; ratio: number }> = [
  { token: "1:1", ratio: 1 },
  { token: "16:9", ratio: 16 / 9 },
  { token: "9:16", ratio: 9 / 16 },
  { token: "4:3", ratio: 4 / 3 },
  { token: "3:4", ratio: 3 / 4 },
  { token: "3:2", ratio: 3 / 2 },
  { token: "2:3", ratio: 2 / 3 },
  { token: "2:1", ratio: 2 },
  { token: "1:2", ratio: 0.5 },
  { token: "19.5:9", ratio: 19.5 / 9 },
  { token: "9:19.5", ratio: 9 / 19.5 },
  { token: "20:9", ratio: 20 / 9 },
  { token: "9:20", ratio: 9 / 20 },
];

const STANDARD_ASPECT_RATIO_PATTERN = /^\d+(?:\.\d+)?:\d+(?:\.\d+)?$/u;
const PIXEL_SIZE_PATTERN = /^(\d+)x(\d+)$/iu;

export interface ResolvedXaiAspectRatio {
  /** Passed directly to AI SDK `generateImage({ aspectRatio })`. */
  aspectRatio?: `${number}:${number}`;
  /** Passed via `providerOptions.xai.aspect_ratio` for non-numeric tokens such as `"auto"`. */
  providerAspectRatio?: string;
}

/**
 * Resolves SpaceXSI `aspect_ratio` from explicit `aspectRatio` or a `WIDTHxHEIGHT` `size` hint.
 * `@ai-sdk/xai` image models ignore `size` and only transmit `aspect_ratio`, so Spirit's pixel-size
 * inputs (e.g. `1024x1024`, `1536x1024`, `1792x1024`) snap to the closest SpaceXSI aspect ratio.
 */
export function resolveXaiImageAspectRatio(input: {
  aspectRatio?: string;
  size?: string;
}): ResolvedXaiAspectRatio {
  const explicit = input.aspectRatio?.trim();
  if (explicit) {
    if (explicit.toLowerCase() === "auto") {
      return { providerAspectRatio: "auto" };
    }
    if (STANDARD_ASPECT_RATIO_PATTERN.test(explicit)) {
      return { aspectRatio: explicit as `${number}:${number}` };
    }
    return { providerAspectRatio: explicit };
  }

  const size = input.size?.trim();
  if (!size) {
    return {};
  }
  const match = PIXEL_SIZE_PATTERN.exec(size);
  if (!match) {
    return {};
  }
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return {};
  }

  const target = width / height;
  let best = XAI_SUPPORTED_ASPECT_RATIOS[0]!;
  let bestDistance = Math.abs(Math.log(target / best.ratio));
  for (let i = 1; i < XAI_SUPPORTED_ASPECT_RATIOS.length; i += 1) {
    const candidate = XAI_SUPPORTED_ASPECT_RATIOS[i]!;
    const distance = Math.abs(Math.log(target / candidate.ratio));
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return { aspectRatio: best.token as `${number}:${number}` };
}

function readImageRevisedPrompt(providerMetadata: unknown): string | undefined {
  if (typeof providerMetadata !== "object" || providerMetadata === null) {
    return undefined;
  }
  const xaiMeta = (providerMetadata as Record<string, unknown>).xai;
  if (typeof xaiMeta !== "object" || xaiMeta === null) {
    return undefined;
  }
  const revised = (xaiMeta as { revisedPrompt?: unknown }).revisedPrompt;
  return typeof revised === "string" && revised.trim().length > 0 ? revised.trim() : undefined;
}

function fallbackMediaTypeForOutputFormat(outputFormat: string | undefined): string {
  const normalized = outputFormat?.trim().toLowerCase();
  if (normalized === "jpeg" || normalized === "jpg") {
    return "image/jpeg";
  }
  if (normalized === "webp") {
    return "image/webp";
  }
  return "image/png";
}

function toImageGenerationError(error: unknown, signal: AbortSignal): ProviderContractError {
  if (error instanceof ProviderContractError) {
    return error;
  }
  if (signal.aborted) {
    return new ProviderContractError(
      {
        kind: "aborted",
        retryable: false,
        message: "SpaceXSI image generation was aborted.",
      },
      { cause: error },
    );
  }
  if (APICallError.isInstance(error)) {
    const status = error.statusCode;
    const classified =
      status !== undefined
        ? classifyHttpStatus(status)
        : { kind: "network" as const, retryable: true };
    const body = typeof error.responseBody === "string" ? error.responseBody.trim() : "";
    return new ProviderContractError(
      {
        kind: classified.kind,
        retryable: classified.retryable,
        message:
          body ||
          error.message ||
          `SpaceXSI image generation failed${status !== undefined ? ` with HTTP ${status}` : ""}.`,
        ...(status !== undefined ? { detail: { status } } : {}),
      },
      { cause: error },
    );
  }
  return new ProviderContractError(
    {
      kind: "server",
      retryable: false,
      message: `SpaceXSI image generation failed: ${error instanceof Error ? error.message : String(error)}`,
    },
    { cause: error },
  );
}

/**
 * Creates the SpaceXSI `imageGeneration` capability backed by AI SDK `generateImage` and
 * `@ai-sdk/xai` `client.image()`. Supports both text-to-image generation and single/multi-image
 * reference editing (`/images/edits`).
 */
export function createXaiImageGeneration(
  ctx: ProviderInstanceContext,
  options: {
    baseUrl: string;
    apiKey: () => Promise<string>;
  },
): ProviderImageGenerationCapability {
  return {
    async generate(request) {
      if (
        request.count !== undefined &&
        (!Number.isInteger(request.count) || request.count < 1 || request.count > 10)
      ) {
        throw new ProviderContractError({
          kind: "invalid-request",
          retryable: false,
          message: "SpaceXSI image generation count must be an integer between 1 and 10.",
        });
      }

      const apiKey = await options.apiKey();
      const client = createXai({
        baseURL: options.baseUrl,
        apiKey,
        fetch: ctx.fetch,
      });

      const references = request.referenceImages ?? [];
      const encodedImages =
        references.length > 0
          ? await Promise.all(
              references.map(async (ref) => {
                const loaded = await ctx.assets.read(ref);
                const mimeType = loaded.mimeType?.trim() || ref.mimeType?.trim();
                if (mimeType) {
                  return `data:${mimeType};base64,${Buffer.from(loaded.bytes).toString("base64")}`;
                }
                return loaded.bytes;
              }),
            )
          : undefined;

      const resolvedAspect = resolveXaiImageAspectRatio({
        ...(request.aspectRatio !== undefined ? { aspectRatio: request.aspectRatio } : {}),
        ...(request.size !== undefined ? { size: request.size } : {}),
      });

      const xaiOptions: XaiImageModelOptions = {
        ...(resolvedAspect.providerAspectRatio !== undefined
          ? { aspect_ratio: resolvedAspect.providerAspectRatio }
          : {}),
        ...(request.outputFormat?.trim() ? { output_format: request.outputFormat.trim() } : {}),
      };

      const hasXaiOptions = Object.keys(xaiOptions).length > 0;
      const prompt =
        encodedImages && encodedImages.length > 0
          ? { text: request.prompt, images: encodedImages }
          : request.prompt;

      let result: Awaited<ReturnType<typeof generateImage>>;
      try {
        result = await generateImage({
          model: client.image(request.model),
          prompt,
          ...(resolvedAspect.aspectRatio !== undefined
            ? { aspectRatio: resolvedAspect.aspectRatio }
            : {}),
          ...(request.count !== undefined ? { n: request.count } : {}),
          ...(hasXaiOptions ? { providerOptions: { xai: xaiOptions } } : {}),
          abortSignal: request.signal,
          maxRetries: 0,
        });
      } catch (error) {
        throw toImageGenerationError(error, request.signal);
      }

      const generatedImages = result.images.length > 0 ? result.images : [result.image];
      const fallbackMediaType = fallbackMediaTypeForOutputFormat(request.outputFormat);
      const items: ProviderGeneratedMediaItem[] = [];
      for (const img of generatedImages) {
        if (!img) {
          continue;
        }
        const asset = await ctx.assets.save(img.uint8Array, img.mediaType || fallbackMediaType);
        const revisedPrompt = readImageRevisedPrompt(img.providerMetadata);
        items.push({
          asset,
          ...(revisedPrompt !== undefined ? { revisedPrompt } : {}),
        });
      }

      if (items.length === 0) {
        throw new ProviderContractError({
          kind: "server",
          retryable: false,
          message: "SpaceXSI image generation returned no images.",
        });
      }

      return { images: items };
    },
  };
}
