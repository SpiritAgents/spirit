import { downloadProviderMedia } from "@spiritagent/provider/presets/media-download";
import { type ProviderImageGenerationCapability } from "@spiritagent/image-generate/provider";
import {
  ProviderContractError,
  type ProviderGeneratedMediaItem,
  type ProviderInstanceContext,
} from "@spiritagent/provider";
import {
  withoutRedirects,
  asRecord,
  fetchProviderJson,
  readNonEmptyString,
  stripTrailingSlashes,
} from "@spiritagent/provider/helpers";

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
      const baseUrl = stripTrailingSlashes(options.baseUrl.trim());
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
        output_format: request.outputFormat ?? "webp",
        ...(editing && encodedReferences ? { images: encodedReferences } : {}),
      };

      const apiKey = await options.apiKey();
      // Muse Image rejects OpenAI's moderation field; it is deliberately never forwarded.
      const rawPayload = await fetchProviderJson({
        fetch: withoutRedirects(ctx.fetch),
        url: `${baseUrl}/images/${editing ? "edits" : "generations"}`,
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        signal: request.signal,
        label: "Muse Image request",
      });
      const payload = asRecord(rawPayload);
      const data = payload?.data;
      if (!Array.isArray(data) || data.length === 0) {
        throw new ProviderContractError({
          kind: "server",
          retryable: false,
          message: "Muse Image returned no images.",
        });
      }

      const rawOutputFormat = payload?.output_format;
      const outputFormat =
        rawOutputFormat === "webp" || rawOutputFormat === "png" || rawOutputFormat === "jpeg"
          ? rawOutputFormat
          : (request.outputFormat ?? "webp");
      const fallbackMimeType = `image/${outputFormat === "jpg" ? "jpeg" : outputFormat}`;

      const images: ProviderGeneratedMediaItem[] = [];
      for (const rawItem of data) {
        const item = asRecord(rawItem);
        if (!item) {
          throw new ProviderContractError({
            kind: "server",
            retryable: false,
            message: "Muse Image result had neither b64_json nor url.",
          });
        }
        let bytes: Uint8Array;
        let mediaType = fallbackMimeType;
        const b64 = readNonEmptyString(item.b64_json);
        const imageUrl = readNonEmptyString(item.url);
        if (b64) {
          bytes = new Uint8Array(Buffer.from(b64, "base64"));
        } else if (imageUrl) {
          ({ data: bytes, mediaType } = await downloadProviderMedia({
            url: imageUrl,
            baseUrl,
            fetch: ctx.fetch,
            signal: request.signal,
            fallbackMimeType,
          }));
        } else {
          throw new ProviderContractError({
            kind: "server",
            retryable: false,
            message: "Muse Image result had neither b64_json nor url.",
          });
        }

        const asset = await ctx.assets.save(bytes, mediaType);
        const revisedPrompt = readNonEmptyString(item.revised_prompt);
        images.push({
          asset,
          ...(revisedPrompt ? { revisedPrompt } : {}),
        });
      }

      return { images };
    },
  };
}
