import { createDownload } from "ai";
import { classifyHttpStatus, ProviderContractError } from "../error.js";

const downloadPublicAsset = createDownload();
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/**
 * Only a configured origin may be a local service. Keep CDN URLs on the SDK's
 * DNS-pinned transport, including redirects from a configured origin. Never
 * attach provider credentials or include a signed download URL in an error.
 */
export async function downloadProviderMedia(input: {
  url: string;
  baseUrl: string;
  fetch: typeof globalThis.fetch;
  signal: AbortSignal;
  fallbackMimeType: string;
}): Promise<{ data: Uint8Array; mediaType: string }> {
  const { signal, fallbackMimeType } = input;
  try {
    const origin = new URL(input.baseUrl).origin;
    let target = new URL(input.url, input.baseUrl);
    for (let hops = 0; hops <= 5; hops++) {
      signal.throwIfAborted();
      if (target.username || target.password || !/^https?:$/u.test(target.protocol)) break;

      let data: Uint8Array;
      let type: string | undefined;
      if (target.origin === origin) {
        const response = await input.fetch(target.href, { signal, redirect: "manual" });
        if (!response.ok) {
          await response.body?.cancel().catch(() => {});
          const location = response.headers.get("location");
          if (REDIRECTS.has(response.status) && location) {
            target = new URL(location, target);
            continue;
          }
          const { kind, retryable } = classifyHttpStatus(response.status);
          throw new ProviderContractError({
            kind,
            retryable,
            message: `Media download failed with HTTP ${response.status}.`,
            detail: { status: response.status },
          });
        }
        data = new Uint8Array(await response.arrayBuffer());
        type = response.headers.get("content-type") ?? undefined;
      } else {
        ({ data, mediaType: type } = await downloadPublicAsset({
          url: target,
          abortSignal: signal,
        }));
      }
      signal.throwIfAborted();
      const mime = type?.split(";", 1)[0]?.trim().toLowerCase();
      const mediaType = !mime || mime === "application/octet-stream" ? fallbackMimeType : mime;
      if (!data.byteLength || !mediaType.startsWith(fallbackMimeType.split("/")[0] + "/")) break;
      return { data, mediaType };
    }
  } catch (error) {
    if (error instanceof ProviderContractError) throw error;
    throw new ProviderContractError({
      kind: signal.aborted ? "aborted" : "network",
      retryable: !signal.aborted,
      message: signal.aborted
        ? "Media download was cancelled."
        : "Failed to download generated media.",
    });
  }
  throw new ProviderContractError({
    kind: "server",
    retryable: false,
    message: "The provider returned an invalid media download.",
  });
}
