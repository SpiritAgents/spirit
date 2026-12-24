import type { ProviderImageGenerationCapability } from "@spiritagent/image-generate/provider";
import { ProviderContractError, type ProviderInstanceContext } from "@spiritagent/provider";
import {
  withoutRedirects,
  asRecord,
  fetchProviderJson,
  readNonEmptyString,
} from "@spiritagent/provider/helpers";

function fail(kind: "server" | "invalid-request", message: string): never {
  throw new ProviderContractError({ kind, message, retryable: false });
}

function decodeImages(payload: unknown) {
  const result = asRecord(payload);
  const error = readNonEmptyString(asRecord(result?.error)?.message);
  if (error) fail("server", error);
  const images: { bytes: Uint8Array; mimeType: string }[] = [];
  for (const choice of Array.isArray(result?.choices) ? result.choices : []) {
    const items = asRecord(asRecord(choice)?.message)?.images;
    if (!Array.isArray(items)) continue;
    for (const item of items) {
      // OpenRouter embeds generated images in data URLs. Never fetch a URL from
      // model output or forward provider credentials to it.
      const url = readNonEmptyString(asRecord(asRecord(item)?.image_url)?.url);
      const match = url?.match(/^data:(image\/(?:png|jpeg|webp|gif));base64,([a-z\d+/]+={0,2})$/iu);
      if (!match || match[2]!.length % 4 === 1) {
        fail("server", "OpenRouter returned an invalid image data URL.");
      }
      const bytes = Buffer.from(match[2]!, "base64");
      if (!bytes.byteLength) fail("server", "OpenRouter returned an empty image.");
      images.push({ bytes, mimeType: match[1]!.toLowerCase() });
    }
  }
  if (!images.length) fail("server", "OpenRouter returned no generated images.");
  return images;
}

export function createOpenRouterImageCapability(
  ctx: ProviderInstanceContext,
  options: { baseUrl: string; requireApiKey: () => Promise<string> },
): ProviderImageGenerationCapability {
  return {
    async generate(request) {
      const { model, prompt, profile, referenceImages = [], signal } = request;
      signal.throwIfAborted();
      if (
        request.count !== undefined ||
        request.outputFormat ||
        request.responseFormat ||
        request.size
      ) {
        fail(
          "invalid-request",
          "OpenRouter image generation supports aspect_ratio and reference images only.",
        );
      }
      if (referenceImages.length > 10)
        fail("invalid-request", "Provide up to ten reference images.");
      if (referenceImages.length && profile && !profile.capabilities.includes("image")) {
        fail("invalid-request", "The selected model does not accept reference images.");
      }
      const key = await options.requireApiKey();
      const references = await Promise.all(
        referenceImages.map(async (ref) => {
          signal.throwIfAborted();
          const { bytes, mimeType } = await ctx.assets.read(ref);
          if (!/^image\/[\w.+-]+$/iu.test(mimeType) || !bytes.byteLength)
            fail("invalid-request", "Expected a nonempty reference image.");
          return {
            type: "image_url",
            image_url: {
              url: "data:" + mimeType + ";base64," + Buffer.from(bytes).toString("base64"),
            },
          };
        }),
      );
      const content = references.length ? [{ type: "text", text: prompt }, ...references] : prompt;
      const result = await fetchProviderJson({
        fetch: withoutRedirects(ctx.fetch),
        url: options.baseUrl + "/chat/completions",
        method: "POST",
        headers: {
          Authorization: "Bearer " + key,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model,
          modalities: profile?.capabilities.includes("languageModel")
            ? ["image", "text"]
            : ["image"],
          messages: [{ role: "user", content }],
          ...(request.aspectRatio ? { image_config: { aspect_ratio: request.aspectRatio } } : {}),
        }),
        signal,
        label: "OpenRouter image generation",
      });
      signal.throwIfAborted();
      const images = await Promise.all(
        decodeImages(result).map(async ({ bytes, mimeType }) => ({
          asset: await ctx.assets.save(bytes, mimeType),
        })),
      );
      return { images };
    },
  };
}
