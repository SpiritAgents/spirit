import {
  classifyHttpStatus,
  ProviderContractError,
  type ProviderGeneratedMediaItem,
  type ProviderImageGenerationCapability,
  type ProviderInstanceContext,
} from "@spiritagent/provider";

interface MetaImageResultItem {
  b64_json?: string;
  url?: string;
  revised_prompt?: string;
}

const DEFAULT_META_IMAGE_SIZE = "1024x1024";

export function createMetaImageGeneration(
  ctx: ProviderInstanceContext,
  options: {
    baseUrl: string;
    apiKey: () => Promise<string>;
  },
): ProviderImageGenerationCapability {
  return {
    async generate(request) {
      const baseUrl = options.baseUrl.trim().replace(/\/+$/u, "");
      if (!baseUrl) {
        throw new ProviderContractError({
          kind: "invalid-request",
          retryable: false,
          message: "Meta image generation requires a baseUrl.",
        });
      }

      const references = request.referenceImages ?? [];
      const count = request.count ?? 1;
      if (!Number.isInteger(count) || count < 1 || count > 10) {
        throw new ProviderContractError({
          kind: "invalid-request",
          retryable: false,
          message: "Muse Image generation count must be between 1 and 10.",
        });
      }
      if (references.length > 10) {
        throw new ProviderContractError({
          kind: "invalid-request",
          retryable: false,
          message: "Muse Image editing accepts between 1 and 10 reference images.",
        });
      }

      const size = (request.size ?? DEFAULT_META_IMAGE_SIZE).trim();
      if (!/^\d+x\d+$/iu.test(size)) {
        throw new ProviderContractError({
          kind: "invalid-request",
          retryable: false,
          message: "Muse Image size must use WxH aspect-ratio dimensions.",
        });
      }

      const editing = references.length > 0;
      const encodedReferences = editing
        ? await Promise.all(
            references.map(async (ref) => {
              const loaded = await ctx.assets.read(ref);
              const mimeType = loaded.mimeType || ref.mimeType || "image/png";
              return {
                image_url: `data:${mimeType};base64,${Buffer.from(loaded.bytes).toString("base64")}`,
              };
            }),
          )
        : undefined;

      const body: Record<string, unknown> = {
        model: request.model,
        prompt: request.prompt,
        n: count,
        size,
        response_format: "b64_json",
        ...(request.outputFormat ? { output_format: request.outputFormat } : {}),
        ...(editing && encodedReferences ? { images: encodedReferences } : {}),
      };

      const apiKey = await options.apiKey();
      // Muse Image rejects OpenAI's moderation field; it is deliberately never forwarded.
      let response: Response;
      try {
        response = await ctx.fetch(`${baseUrl}/images/${editing ? "edits" : "generations"}`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(body),
          signal: request.signal,
        });
      } catch (error) {
        throw new ProviderContractError(
          {
            kind: request.signal.aborted ? "aborted" : "network",
            retryable: !request.signal.aborted,
            message: `Muse Image request failed: ${error instanceof Error ? error.message : String(error)}`,
          },
          { cause: error },
        );
      }

      if (!response.ok) {
        const errorBody = await response.text().catch(() => "");
        const { kind, retryable } = classifyHttpStatus(response.status);
        throw new ProviderContractError({
          kind,
          retryable,
          message: `Muse Image request failed (${response.status}): ${errorBody.trim() || response.statusText}`,
          detail: { status: response.status },
        });
      }

      const payload = (await response.json()) as {
        data?: MetaImageResultItem[];
        output_format?: string;
      };
      if (!Array.isArray(payload.data) || payload.data.length === 0) {
        throw new ProviderContractError({
          kind: "server",
          retryable: false,
          message: "Muse Image returned no images.",
        });
      }

      const outputFormat =
        payload.output_format === "webp" ||
        payload.output_format === "png" ||
        payload.output_format === "jpeg"
          ? payload.output_format
          : (request.outputFormat ?? "webp");
      const mediaType = `image/${outputFormat === "jpg" ? "jpeg" : outputFormat}`;

      const images: ProviderGeneratedMediaItem[] = [];
      for (const item of payload.data) {
        let bytes: Uint8Array;
        if (typeof item.b64_json === "string" && item.b64_json.trim().length > 0) {
          bytes = new Uint8Array(Buffer.from(item.b64_json, "base64"));
        } else if (typeof item.url === "string" && item.url.trim().length > 0) {
          const downloadRes = await ctx.fetch(item.url.trim(), { signal: request.signal });
          if (!downloadRes.ok) {
            const errText = await downloadRes.text().catch(() => "");
            throw new ProviderContractError({
              kind: "network",
              retryable: true,
              message: `Muse Image download failed (${downloadRes.status}): ${errText.trim() || downloadRes.statusText}`,
              detail: { status: downloadRes.status },
            });
          }
          bytes = new Uint8Array(await downloadRes.arrayBuffer());
        } else {
          throw new ProviderContractError({
            kind: "server",
            retryable: false,
            message: "Muse Image result had neither b64_json nor url.",
          });
        }

        const asset = await ctx.assets.save(bytes, mediaType);
        images.push({
          asset,
          ...(item.revised_prompt ? { revisedPrompt: item.revised_prompt } : {}),
        });
      }

      return { images };
    },
  };
}
