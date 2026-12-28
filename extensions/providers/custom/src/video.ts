import {
  classifyHttpStatus,
  ProviderContractError,
  type ProviderInstanceContext,
} from "@spiritagent/provider";
import {
  asRecord,
  fetchProviderJson,
  pollWithBackoff,
  readNonEmptyString,
  withoutRedirects,
} from "@spiritagent/provider/helpers";
import type { ProviderVideoGenerationCapability } from "@spiritagent/video-generate/provider";

function invalidVideo(message: string) {
  return new ProviderContractError({ kind: "server", retryable: false, message });
}

function completed(payload: unknown): boolean {
  const job = asRecord(payload);
  switch (job?.status) {
    case "completed":
      return true;
    case "queued":
    case "in_progress":
      return false;
    case "failed":
    case "cancelled":
      throw invalidVideo(
        readNonEmptyString(asRecord(job.error)?.message) ?? "Video generation failed.",
      );
    default:
      throw invalidVideo("Invalid video job status.");
  }
}

export function createVideoGeneration(
  ctx: ProviderInstanceContext,
  options: {
    baseUrl: string;
    apiKey: () => Promise<string | undefined>;
    headers?: Record<string, string>;
  },
): ProviderVideoGenerationCapability {
  const fetch = withoutRedirects(ctx.fetch);
  return {
    async generate({ model, prompt, durationSeconds, resolution, signal }) {
      const headers = new Headers(options.headers);
      headers.delete("content-type");
      const key = await options.apiKey();
      if (key) headers.set("authorization", `Bearer ${key}`);
      const body = new FormData();
      body.set("model", model);
      body.set("prompt", prompt);
      if (durationSeconds !== undefined) body.set("seconds", String(durationSeconds));
      if (resolution) body.set("size", resolution);

      const url = `${options.baseUrl}/videos`;
      const request = { fetch, headers, signal, label: "Video generation" };
      const job = await fetchProviderJson({ ...request, url, method: "POST", body });
      const id = readNonEmptyString(asRecord(job)?.id);
      if (!id || id === "." || id === "..") throw invalidVideo("Invalid video job ID.");
      const jobUrl = `${url}/${encodeURIComponent(id)}`;
      if (!completed(job)) {
        await pollWithBackoff(
          async () => {
            const status = await fetchProviderJson({ ...request, url: jobUrl });
            return completed(status) ? true : undefined;
          },
          { signal, timeoutMessage: "Video generation timed out." },
        );
      }

      // Only the configured endpoint receives credentials, including on content retrieval.
      headers.set("accept", "video/*");
      const response = await fetch(`${jobUrl}/content`, { headers, signal });
      if (!response.ok) {
        await response.body?.cancel();
        throw new ProviderContractError({
          ...classifyHttpStatus(response.status),
          message: `Video download failed with HTTP ${response.status}.`,
          detail: { status: response.status },
        });
      }
      const type = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
      const mime = !type || type === "application/octet-stream" ? "video/mp4" : type;
      if (!mime.startsWith("video/")) {
        await response.body?.cancel();
        throw invalidVideo("Expected video content.");
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      signal.throwIfAborted();
      if (!bytes.length) throw invalidVideo("Empty video content.");
      return { videos: [{ asset: await ctx.assets.save(bytes, mime) }] };
    },
  };
}
