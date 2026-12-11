import {
  ProviderContractError,
  type ProviderGeneratedMediaItem,
  type ProviderImageGenerationCapability,
  type ProviderImageGenerationRequest,
  type ProviderInstanceContext,
} from "@spiritagent/provider";
import { asRecord, fetchProviderJson, readNonEmptyString } from "@spiritagent/provider/helpers";

const STEPFUN_IMAGES_PATH = "/v1/images/generations";

/**
 * Maps `WxH` dimensions for StepFun image generation; `step-image-edit-2` expects swapped `HxW`.
 */
export function mapStepFunImageSize(model: string, size: string | undefined): string | undefined {
  const normalized = readNonEmptyString(size);
  if (!normalized) {
    return undefined;
  }
  const match = /^(\d+)x(\d+)$/iu.exec(normalized);
  if (!match) {
    return normalized;
  }
  const [, width, height] = match;
  if (model.trim() === "step-image-edit-2") {
    return `${height}x${width}`;
  }
  return `${width}x${height}`;
}

export function resolveStepFunImageGenerationUrl(baseUrl: string): string {
  const trimmed = readNonEmptyString(baseUrl);
  if (!trimmed) {
    throw new ProviderContractError({
      kind: "invalid-request",
      retryable: false,
      message: "StepFun image generation requires a valid baseUrl.",
    });
  }
  return `${new URL(trimmed).origin}${STEPFUN_IMAGES_PATH}`;
}

export function createStepFunImageGeneration(
  ctx: ProviderInstanceContext,
  options: {
    baseUrl: string;
    apiKey: () => Promise<string>;
  },
): ProviderImageGenerationCapability {
  async function requestImage(
    apiKey: string,
    request: ProviderImageGenerationRequest,
    responseFormat: "b64_json" | "url",
  ): Promise<unknown> {
    const url = resolveStepFunImageGenerationUrl(options.baseUrl);
    const mappedSize = mapStepFunImageSize(request.model, request.size);

    return fetchProviderJson({
      fetch: ctx.fetch,
      url,
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: request.model,
        prompt: request.prompt,
        response_format: responseFormat,
        ...(mappedSize ? { size: mappedSize } : {}),
      }),
      signal: request.signal,
      label: "StepFun image generation",
    });
  }

  return {
    async generate(request) {
      const apiKey = await options.apiKey();
      let payload: unknown;
      try {
        payload = await requestImage(apiKey, request, "b64_json");
      } catch (error) {
        const hasHttpStatus =
          error instanceof ProviderContractError &&
          typeof asRecord(error.providerError.detail)?.status === "number";
        if (!hasHttpStatus) {
          throw error;
        }
        payload = await requestImage(apiKey, request, "url");
      }

      const rawData = asRecord(payload)?.data;
      const items = Array.isArray(rawData) ? rawData : [];
      const images: ProviderGeneratedMediaItem[] = [];

      for (const rawItem of items) {
        const item = asRecord(rawItem);
        if (!item) {
          continue;
        }
        const revisedPrompt = readNonEmptyString(item.revised_prompt);
        const b64 = readNonEmptyString(item.b64_json);
        if (b64) {
          const bytes = Uint8Array.from(Buffer.from(b64, "base64"));
          const asset = await ctx.assets.save(bytes, "image/png");
          images.push({
            asset,
            ...(revisedPrompt ? { revisedPrompt } : {}),
          });
          continue;
        }

        const imageUrl = readNonEmptyString(item.url);
        if (!imageUrl) {
          continue;
        }

        const downloadResponse = await ctx.fetch(imageUrl, { signal: request.signal });
        if (!downloadResponse.ok) {
          const body = await downloadResponse.text().catch(() => "");
          throw new ProviderContractError({
            kind: "network",
            retryable: true,
            message: `StepFun image download failed (${downloadResponse.status}): ${body.trim() || downloadResponse.statusText}`,
            detail: { status: downloadResponse.status },
          });
        }
        const mimeType =
          downloadResponse.headers.get("content-type")?.split(";")[0]?.trim() || "image/png";
        const bytes = new Uint8Array(await downloadResponse.arrayBuffer());
        const asset = await ctx.assets.save(bytes, mimeType);
        images.push({
          asset,
          ...(revisedPrompt ? { revisedPrompt } : {}),
        });
      }

      if (images.length === 0) {
        throw new ProviderContractError({
          kind: "server",
          retryable: false,
          message: "StepFun image generation returned no image data.",
        });
      }

      return { images };
    },
  };
}
