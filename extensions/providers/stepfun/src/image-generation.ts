import {
  classifyHttpStatus,
  ProviderContractError,
  type ProviderGeneratedMediaItem,
  type ProviderImageGenerationCapability,
  type ProviderImageGenerationRequest,
  type ProviderInstanceContext,
} from "@spiritagent/provider";

const STEPFUN_IMAGES_PATH = "/v1/images/generations";

interface StepFunImageResponse {
  data?: Array<{ url?: string; b64_json?: string; revised_prompt?: string }>;
}

/**
 * Maps `WxH` dimensions for StepFun image generation; `step-image-edit-2` expects swapped `HxW`.
 */
export function mapStepFunImageSize(model: string, size: string | undefined): string | undefined {
  if (!size) {
    return undefined;
  }
  const normalized = size.trim();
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
  const trimmed = baseUrl.trim();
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
  ): Promise<StepFunImageResponse> {
    const url = resolveStepFunImageGenerationUrl(options.baseUrl);
    const mappedSize = mapStepFunImageSize(request.model, request.size);

    let response: Response;
    try {
      response = await ctx.fetch(url, {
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
      });
    } catch (error) {
      throw new ProviderContractError(
        {
          kind: request.signal.aborted ? "aborted" : "network",
          retryable: !request.signal.aborted,
          message: `StepFun image generation request failed: ${error instanceof Error ? error.message : String(error)}`,
        },
        { cause: error },
      );
    }

    if (!response.ok) {
      const body = await response.text().catch(() => "");
      const { kind, retryable } = classifyHttpStatus(response.status);
      throw new ProviderContractError({
        kind,
        retryable,
        message: `StepFun image generation failed (${response.status}): ${body.trim() || response.statusText}`,
        detail: { status: response.status },
      });
    }

    return (await response.json()) as StepFunImageResponse;
  }

  return {
    async generate(request) {
      const apiKey = await options.apiKey();
      let payload: StepFunImageResponse;
      try {
        payload = await requestImage(apiKey, request, "b64_json");
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!message.includes("StepFun image generation failed")) {
          throw error;
        }
        payload = await requestImage(apiKey, request, "url");
      }

      const items = Array.isArray(payload.data) ? payload.data : [];
      const images: ProviderGeneratedMediaItem[] = [];

      for (const item of items) {
        const b64 = item.b64_json?.trim();
        if (b64) {
          const bytes = Uint8Array.from(Buffer.from(b64, "base64"));
          const asset = await ctx.assets.save(bytes, "image/png");
          images.push({
            asset,
            ...(item.revised_prompt ? { revisedPrompt: item.revised_prompt } : {}),
          });
          continue;
        }

        const imageUrl = item.url?.trim();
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
          ...(item.revised_prompt ? { revisedPrompt: item.revised_prompt } : {}),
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
