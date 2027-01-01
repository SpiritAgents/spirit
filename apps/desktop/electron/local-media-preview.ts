import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";

import { product } from "@spiritagent/product";
import { openMediaPreview } from "@spiritagent/workspace/media-preview";

export const LOCAL_VIDEO_HOST = "local-video";
const MAX_VIDEO_HANDLES = 512;

export async function readLocalImagePreviewDataUrl(filePath: string): Promise<string | null> {
  try {
    const image = await openMediaPreview(filePath, "image");
    if (!image?.stream) return null;
    // The preview stream reads from the validated descriptor on demand. Request a
    // larger first chunk and let Node carry incomplete base64 groups across reads.
    const stream = image.stream.setEncoding("base64");
    let encoded: string = stream.read(1024 * 1024) ?? "";
    for await (const chunk of stream) encoded += chunk;
    return `data:${image.headers["Content-Type"]};base64,${encoded}`;
  } catch {
    return null;
  }
}

interface VideoHandle {
  filePath: string;
  frameTreeNodeId: number;
  origin: string;
}

export type RegisterLocalVideo = (
  filePath: string,
  frame: Electron.WebFrameMain,
) => Promise<string | null>;

export function createLocalVideoPreviews(maxHandles = MAX_VIDEO_HANDLES) {
  const handles = new Map<string, VideoHandle>();
  const register: RegisterLocalVideo = async (filePath, frame) => {
    try {
      const { frameTreeNodeId, origin } = frame;
      if (frame.detached || frame.parent !== null || !origin || origin === "null") return null;
      const video = await openMediaPreview(filePath, "video");
      if (!video?.stream) return null;
      // Never pin an open descriptor in the registry. Each seek revalidates the file.
      video.stream.destroy();
      const url = `${product.urlProtocol}://${LOCAL_VIDEO_HOST}/${randomUUID()}`;
      if (handles.size >= maxHandles) {
        const oldest = handles.keys().next().value;
        if (oldest) handles.delete(oldest);
      }
      handles.set(url, { filePath, frameTreeNodeId, origin });
      return url;
    } catch {
      return null;
    }
  };

  const isAllowed = (details: Electron.OnBeforeRequestListenerDetails): boolean => {
    const entry = handles.get(details.url);
    const { frame } = details;
    return Boolean(
      entry &&
      details.resourceType === "media" &&
      frame &&
      !frame.detached &&
      frame.parent === null &&
      frame.frameTreeNodeId === entry.frameTreeNodeId &&
      frame.origin === entry.origin &&
      details.initiatorOrigin === entry.origin,
    );
  };

  // Electron adds initiatorOrigin to protocol requests but types them as standard Requests.
  const handle = async (request: Request & { initiatorOrigin?: string }): Promise<Response> => {
    const entry = handles.get(request.url);
    if (!entry || request.method !== "GET" || request.initiatorOrigin !== entry.origin) {
      return new Response(null, { status: 404 });
    }
    handles.delete(request.url);
    handles.set(request.url, entry);
    const video = await openMediaPreview(
      entry.filePath,
      "video",
      request.headers.get("Range") ?? undefined,
    ).catch(() => undefined);
    if (!video) return new Response(null, { status: 404 });
    // Use a chunk limit, not the Node byte watermark interpreted as a chunk count.
    const body = video.stream
      ? Readable.toWeb(video.stream, { strategy: { highWaterMark: 1 } })
      : null;
    return new Response(body, { status: video.status, headers: video.headers });
  };

  return { register, isAllowed, handle };
}
