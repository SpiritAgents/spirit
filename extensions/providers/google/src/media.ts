import type { ProviderImageGenerationCapability } from "@spiritagent/image-generate/provider";
import type { ProviderVideoGenerationCapability } from "@spiritagent/video-generate/provider";
import {
  classifyHttpStatus,
  ProviderContractError,
  type ModelProfile,
  type ProviderAssetRef,
  type ProviderGeneratedMediaItem,
  type ProviderInstanceContext,
} from "@spiritagent/provider";
import {
  withoutRedirects,
  asRecord,
  fetchProviderJson,
  pollWithBackoff,
  readNonEmptyString,
} from "@spiritagent/provider/helpers";

const GEMINI_IMAGE =
  /^(?:gemini-[\w.-]+-image(?:-(?:generation|preview|latest|\d+))*|(?:gemini-)?nano-banana(?:-[\w.-]+)?)$/iu;
const VEO_VIDEO = /^veo-[\w.-]+$/iu;
const VEO_REFERENCES = /^veo-3\.1(?:-|$)/iu;
const VIDEO_RESOLUTIONS = new Map([
  ["1280x720", "720p"],
  ["1920x1080", "1080p"],
  ["3840x2160", "4k"],
  ["720p", "720p"],
  ["1080p", "1080p"],
  ["4k", "4k"],
]);
const IMAGE_RATIOS = new Set([
  "1:1",
  "2:3",
  "3:2",
  "3:4",
  "4:3",
  "4:5",
  "5:4",
  "9:16",
  "16:9",
  "21:9",
]);
const EXTENDED_IMAGE_RATIOS = new Set(["1:8", "8:1", "1:4", "4:1"]);
const STANDARD_RATIO_MODEL = /^gemini-(?:2\.5-flash|3-pro|3\.1-flash)-image(?:-.*)?$/iu;

export function googleMediaProfile(name: string): ModelProfile | undefined {
  if (GEMINI_IMAGE.test(name)) return { name, capabilities: ["image", "imageGeneration"] };
  if (VEO_VIDEO.test(name)) {
    return {
      name,
      capabilities: VEO_REFERENCES.test(name) ? ["image", "videoGeneration"] : ["videoGeneration"],
    };
  }
  return undefined;
}

function fail(kind: "invalid-request" | "server" | "aborted", message: string): never {
  throw new ProviderContractError({ kind, message, retryable: false });
}

function checkCancelled(signal: AbortSignal): void {
  if (signal.aborted) fail("aborted", "Google media generation was aborted.");
}

async function readReferences(
  ctx: ProviderInstanceContext,
  references: ProviderAssetRef[] = [],
  signal: AbortSignal,
) {
  return Promise.all(
    references.map(async (ref) => {
      checkCancelled(signal);
      const { bytes, mimeType } = await ctx.assets.read(ref);
      if (!mimeType.startsWith("image/") || !bytes.byteLength)
        fail("invalid-request", "Expected a nonempty reference image.");
      const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      return { mimeType, data: view.toString("base64") };
    }),
  );
}

// API keys belong to the configured endpoint. A redirect must never forward a
// custom authentication header or the submitted prompt to a different server.
function googleRequest(
  ctx: ProviderInstanceContext,
  url: string,
  key: string,
  signal: AbortSignal,
  body?: unknown,
) {
  checkCancelled(signal);
  return fetchProviderJson({
    fetch: withoutRedirects(ctx.fetch),
    url,
    headers: { "x-goog-api-key": key, "content-type": "application/json" },
    ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
    signal,
    label: "Google media generation",
  });
}

export function createGeminiImageGeneration(
  ctx: ProviderInstanceContext,
  baseUrl: string,
  requireApiKey: () => Promise<string>,
): ProviderImageGenerationCapability {
  return {
    async generate(request) {
      const { model, prompt, aspectRatio, referenceImages, signal } = request;
      checkCancelled(signal);
      if (!GEMINI_IMAGE.test(model))
        fail("invalid-request", "Expected a Gemini image generation model.");
      if (
        request.size ||
        request.count !== undefined ||
        request.outputFormat ||
        request.responseFormat
      )
        fail(
          "invalid-request",
          "Gemini image generation supports aspect_ratio and reference images only.",
        );
      if (
        aspectRatio &&
        !IMAGE_RATIOS.has(aspectRatio) &&
        (STANDARD_RATIO_MODEL.test(model) || !EXTENDED_IMAGE_RATIOS.has(aspectRatio))
      )
        fail("invalid-request", "Unsupported Gemini image aspect ratio.");
      if (referenceImages && referenceImages.length > 10)
        fail("invalid-request", "Provide up to ten reference images.");
      const key = await requireApiKey();
      const inputs = await readReferences(ctx, referenceImages, signal);
      // The native endpoint also accepts model aliases without a gemini- prefix.
      const result = await googleRequest(
        ctx,
        `${baseUrl}/models/${model}:generateContent`,
        key,
        signal,
        {
          contents: [
            {
              role: "user",
              parts: [{ text: prompt }, ...inputs.map((inlineData) => ({ inlineData }))],
            },
          ],
          generationConfig: {
            responseModalities: ["IMAGE"],
            ...(aspectRatio ? { imageConfig: { aspectRatio } } : {}),
          },
        },
      );

      const images: ProviderGeneratedMediaItem[] = [];
      const candidates = asRecord(result)?.candidates;
      if (Array.isArray(candidates)) {
        for (const entry of candidates) {
          const candidate = asRecord(entry);
          if (candidate?.finishReason && candidate.finishReason !== "STOP") continue;
          const parts = asRecord(candidate?.content)?.parts;
          if (!Array.isArray(parts)) continue;
          for (const part of parts) {
            const record = asRecord(part);
            if (record?.thought) continue;
            const data = asRecord(record?.inlineData);
            const mime = readNonEmptyString(data?.mimeType);
            if (!mime || !/^image\/(?:png|jpeg|webp)$/iu.test(mime)) continue;
            const encoded = readNonEmptyString(data?.data);
            if (!encoded || !/^[a-z0-9+/]+={0,2}$/iu.test(encoded) || encoded.length % 4 === 1)
              fail("server", "Gemini returned invalid image data.");
            const bytes = Buffer.from(encoded, "base64");
            if (!bytes.length) fail("server", "Gemini returned an empty image.");
            checkCancelled(signal);
            images.push({ asset: await ctx.assets.save(bytes, mime) });
          }
        }
      }
      if (!images.length) fail("server", "Gemini returned no generated image.");
      return { images };
    },
  };
}

function videoUrls(value: unknown): string[] | undefined {
  const operation = asRecord(value);
  if (!operation || (operation.done !== undefined && typeof operation.done !== "boolean"))
    fail("server", "Veo returned an invalid operation.");
  const error = asRecord(operation.error);
  if (error) fail("server", readNonEmptyString(error.message) ?? "Veo video generation failed.");
  if (!operation.done) return undefined;
  const result = asRecord(asRecord(operation.response)?.generateVideoResponse);
  const samples = result?.generatedSamples;
  if (!Array.isArray(samples) || !samples.length) fail("server", "Veo returned no video.");
  return samples.map((entry) => {
    const uri = readNonEmptyString(asRecord(asRecord(entry)?.video)?.uri);
    if (!uri) fail("server", "Veo returned a video without a download URL.");
    return uri;
  });
}

async function fetchVideo(
  ctx: ProviderInstanceContext,
  baseUrl: string,
  uri: string,
  key: string,
  signal: AbortSignal,
): Promise<Response> {
  const endpoint = new URL(baseUrl);
  let url = URL.parse(uri);
  // Veo may redirect file downloads to signed storage URLs. Follow those
  // explicitly so no request to a storage origin ever carries an API key.
  for (let redirects = 0; redirects <= 3; redirects++) {
    checkCancelled(signal);
    if (
      !url ||
      (url.protocol !== "http:" && url.protocol !== "https:") ||
      url.username ||
      url.password
    )
      fail("server", "Veo returned an invalid download URL.");
    const authenticated = url.origin === endpoint.origin;
    const signedStorage =
      endpoint.hostname === "generativelanguage.googleapis.com" &&
      url.protocol === "https:" &&
      !url.port &&
      (url.hostname === "storage.googleapis.com" ||
        url.hostname.endsWith(".googleusercontent.com"));
    if (!authenticated && !signedStorage)
      fail("server", "Veo returned a video outside the configured provider.");
    const response = await ctx.fetch(url, {
      ...(authenticated ? { headers: { "x-goog-api-key": key } } : {}),
      redirect: "manual",
      signal,
    });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    const location = response.headers.get("location");
    await response.body?.cancel();
    url = location ? URL.parse(location, url) : null;
  }
  fail("server", "Veo returned too many redirects.");
}

async function downloadVideo(
  ctx: ProviderInstanceContext,
  baseUrl: string,
  uri: string,
  key: string,
  signal: AbortSignal,
): Promise<ProviderGeneratedMediaItem> {
  const response = await fetchVideo(ctx, baseUrl, uri, key, signal);
  if (!response.ok)
    throw new ProviderContractError({
      ...classifyHttpStatus(response.status),
      message: `Veo video download failed with HTTP ${response.status}.`,
      detail: { status: response.status },
    });
  const type = response.headers.get("content-type")?.split(";", 1)[0]?.trim();
  const mime = !type || type === "application/octet-stream" ? "video/mp4" : type;
  if (!mime.startsWith("video/")) fail("server", "Veo returned a non-video download.");
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (!bytes.length) fail("server", "Veo returned an empty video.");
  checkCancelled(signal);
  return { asset: await ctx.assets.save(bytes, mime) };
}

export function createVeoVideoGeneration(
  ctx: ProviderInstanceContext,
  baseUrl: string,
  requireApiKey: () => Promise<string>,
): ProviderVideoGenerationCapability {
  return {
    async generate(request) {
      const { model, prompt, aspectRatio, durationSeconds, resolution, referenceImages, signal } =
        request;
      checkCancelled(signal);
      if (!VEO_VIDEO.test(model)) fail("invalid-request", "Expected a Veo generation model.");
      const outputResolution = resolution && VIDEO_RESOLUTIONS.get(resolution.toLowerCase());
      if (resolution && !outputResolution)
        fail("invalid-request", "Veo supports 720p, 1080p and 4K resolutions.");
      if (aspectRatio && aspectRatio !== "16:9" && aspectRatio !== "9:16")
        fail("invalid-request", "Veo supports 16:9 or 9:16 aspect ratios.");
      if (referenceImages?.length && (!VEO_REFERENCES.test(model) || referenceImages.length > 3))
        fail("invalid-request", "Use Veo 3.1 with up to three reference images.");
      if (
        model.startsWith("veo-3.") &&
        durationSeconds !== undefined &&
        ![4, 6, 8].includes(durationSeconds)
      )
        fail("invalid-request", "Veo 3 accepts durations of 4, 6 or 8 seconds.");
      const key = await requireApiKey();
      const inputs = await readReferences(ctx, referenceImages, signal);
      const created = await googleRequest(
        ctx,
        `${baseUrl}/models/${model}:predictLongRunning`,
        key,
        signal,
        {
          instances: [
            {
              prompt,
              ...(inputs.length
                ? {
                    referenceImages: inputs.map(({ data, mimeType }) => ({
                      image: { bytesBase64Encoded: data, mimeType },
                      referenceType: "asset",
                    })),
                  }
                : {}),
            },
          ],
          parameters: {
            sampleCount: 1,
            ...(aspectRatio ? { aspectRatio } : {}),
            ...(durationSeconds !== undefined ? { durationSeconds } : {}),
            ...(outputResolution ? { resolution: outputResolution } : {}),
          },
        },
      );
      const completed = videoUrls(created);
      const operation = readNonEmptyString(asRecord(created)?.name);
      if (!completed && !operation?.match(/^(?:models\/[\w-][\w.-]*\/)?operations\/[\w-][\w.-]*$/u))
        fail("server", "Veo returned an invalid operation name.");
      const urls =
        completed ??
        (await pollWithBackoff(
          async () => videoUrls(await googleRequest(ctx, `${baseUrl}/${operation}`, key, signal)),
          { signal, timeoutMessage: "Veo video generation timed out." },
        ));
      const videos = await Promise.all(
        urls.map((uri) => downloadVideo(ctx, baseUrl, uri, key, signal)),
      );
      return { videos };
    },
  };
}
