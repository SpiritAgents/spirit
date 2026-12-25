import type {
  HostToolExecutionOutput,
  HostToolModelCompatibilityProfile,
} from "@spiritagent/api/tools";
import {
  createHostToolOutput,
  createHostToolTextOutput,
  type ToolServiceContext,
} from "./tool-service-context.js";

function isImageInputBlocked(profile: HostToolModelCompatibilityProfile | undefined): boolean {
  return profile?.hasExplicitCapabilities === true && profile.capabilities.imageInput !== true;
}

function isVideoInputBlocked(profile: HostToolModelCompatibilityProfile | undefined): boolean {
  return profile?.hasExplicitCapabilities === true && profile.capabilities.videoInput !== true;
}

export function createImageToolOutput(
  ctx: Pick<ToolServiceContext, "getModelCompatibilityProfile">,
  displayPath: string,
  imagePath: string,
  mimeType: string,
  extraFields: Record<string, unknown> = {},
): HostToolExecutionOutput {
  const compatibilityProfile = ctx.getModelCompatibilityProfile?.();
  if (isImageInputBlocked(compatibilityProfile)) {
    return createHostToolTextOutput(
      JSON.stringify({
        kind: "image",
        ...extraFields,
        path: displayPath,
        mimeType,
        attached: false,
        note: "This model does not support image input; the image file cannot be returned as image input.",
      }),
    );
  }

  return createHostToolOutput(
    JSON.stringify({
      kind: "image",
      ...extraFields,
      path: displayPath,
      mimeType,
      attached: true,
      note: "Image file returned as image input.",
    }),
    [{ type: "image", path: imagePath }],
  );
}

export function createVideoToolOutput(
  ctx: Pick<ToolServiceContext, "getModelCompatibilityProfile">,
  displayPath: string,
  videoPath: string,
  mimeType: string,
  extraFields: Record<string, unknown> = {},
): HostToolExecutionOutput {
  const compatibilityProfile = ctx.getModelCompatibilityProfile?.();
  if (isVideoInputBlocked(compatibilityProfile)) {
    return createHostToolTextOutput(
      JSON.stringify({
        kind: "video",
        ...extraFields,
        path: displayPath,
        mimeType,
        attached: false,
        note: "This model does not support video input; the video file cannot be returned as video input.",
      }),
    );
  }

  return createHostToolOutput(
    JSON.stringify({
      kind: "video",
      ...extraFields,
      path: displayPath,
      mimeType,
      attached: true,
      note: "Video file returned as video input.",
    }),
    [{ type: "video", path: videoPath }],
  );
}

export function imageExtensionForMediaType(mediaType: string): string | undefined {
  switch (mediaType) {
    case "image/bmp":
      return ".bmp";
    case "image/gif":
      return ".gif";
    case "image/x-icon":
    case "image/vnd.microsoft.icon":
      return ".ico";
    case "image/jpeg":
      return ".jpg";
    case "image/png":
      return ".png";
    case "image/webp":
      return ".webp";
    default:
      return undefined;
  }
}
