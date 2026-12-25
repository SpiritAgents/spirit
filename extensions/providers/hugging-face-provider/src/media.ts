import { withoutRedirects } from "@spiritagent/provider/helpers";
import { type ProviderImageGenerationCapability } from "@spiritagent/image-generate/provider";
import { type ProviderVideoGenerationCapability } from "@spiritagent/video-generate/provider";
import { HfInference } from "@huggingface/inference";

import {
  classifyHttpStatus,
  ProviderContractError,
  type ProviderInstanceContext,
} from "@spiritagent/provider";

import { resolveHuggingFaceInferenceProvider } from "./inference-provider.js";

function stripRoutingSuffix(modelId: string): string {
  const trimmed = modelId.trim();
  const colonIndex = trimmed.lastIndexOf(":");
  return colonIndex >= 0 ? trimmed.slice(0, colonIndex).trim() : trimmed;
}

function blobMediaType(blob: Blob, fallback: string): string {
  const type = blob.type?.split(";")[0]?.trim();
  return type && type.length > 0 ? type : fallback;
}

function classifyMediaError(
  error: unknown,
  aborted: boolean,
  fallbackMessage: string,
): ProviderContractError {
  if (error instanceof ProviderContractError) {
    return error;
  }
  const err = typeof error === "object" && error !== null ? (error as Record<string, unknown>) : {};
  if (aborted || err.name === "AbortError") {
    return new ProviderContractError(
      {
        kind: "aborted",
        retryable: false,
        message: "Hugging Face media generation was aborted.",
      },
      { cause: error },
    );
  }
  const status =
    typeof err.httpResponse === "object" &&
    err.httpResponse !== null &&
    typeof (err.httpResponse as { status?: unknown }).status === "number"
      ? (err.httpResponse as { status: number }).status
      : typeof err.status === "number"
        ? err.status
        : undefined;
  const message =
    error instanceof Error && error.message.trim() ? error.message.trim() : fallbackMessage;
  if (status !== undefined) {
    const { kind, retryable } = classifyHttpStatus(status);
    return new ProviderContractError(
      { kind, retryable, message, detail: { status } },
      { cause: error },
    );
  }
  return new ProviderContractError(
    { kind: "unknown", retryable: false, message },
    { cause: error },
  );
}

export function createHuggingFaceImageCapability(
  ctx: ProviderInstanceContext,
  options: {
    requireApiKey: () => Promise<string>;
    inferenceProvider?: string;
  },
): ProviderImageGenerationCapability {
  return {
    async generate(request) {
      const apiKey = await options.requireApiKey();
      const provider = resolveHuggingFaceInferenceProvider({
        modelId: request.model,
        ...(options.inferenceProvider ? { inferenceProvider: options.inferenceProvider } : {}),
      });

      const hf = new HfInference(apiKey);
      let blob: Blob;
      try {
        // @huggingface/inference types textToImage as string | Blob unless outputType is passed,
        // and restricts `provider` to a static enum that lags behind dynamic Inference Providers.
        blob = (await hf.textToImage(
          {
            model: stripRoutingSuffix(request.model),
            inputs: request.prompt,
            ...(provider ? { provider: provider as never } : {}),
          },
          {
            fetch: withoutRedirects(ctx.fetch),
            signal: request.signal,
            retry_on_error: false,
          },
        )) as unknown as Blob;
      } catch (error) {
        throw classifyMediaError(
          error,
          request.signal.aborted,
          "Hugging Face image generation failed.",
        );
      }

      const mediaType = blobMediaType(blob, "image/png");
      const data = new Uint8Array(await blob.arrayBuffer());
      const asset = await ctx.assets.save(data, mediaType);
      return { images: [{ asset }] };
    },
  };
}

export function createHuggingFaceVideoCapability(
  ctx: ProviderInstanceContext,
  options: {
    requireApiKey: () => Promise<string>;
    inferenceProvider?: string;
  },
): ProviderVideoGenerationCapability {
  return {
    async generate(request) {
      const apiKey = await options.requireApiKey();
      const provider = resolveHuggingFaceInferenceProvider({
        modelId: request.model,
        ...(options.inferenceProvider ? { inferenceProvider: options.inferenceProvider } : {}),
      });

      const hf = new HfInference(apiKey);
      let blob: Blob;
      try {
        blob = await hf.textToVideo(
          {
            model: stripRoutingSuffix(request.model),
            inputs: request.prompt,
            // @huggingface/inference's static provider union omits dynamic Inference Provider IDs.
            ...(provider ? { provider: provider as never } : {}),
          },
          {
            fetch: withoutRedirects(ctx.fetch),
            signal: request.signal,
            retry_on_error: false,
          },
        );
      } catch (error) {
        throw classifyMediaError(
          error,
          request.signal.aborted,
          "Hugging Face video generation failed.",
        );
      }

      const mediaType = blobMediaType(blob, "video/mp4");
      const data = new Uint8Array(await blob.arrayBuffer());
      const asset = await ctx.assets.save(data, mediaType);
      return { videos: [{ asset }] };
    },
  };
}
