import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import type {
  HostGeneratedImageFile,
  HostGeneratedImageSaveRequest,
  HostGeneratedVideoFile,
  HostGeneratedVideoSaveRequest,
  HostToolExecutionOutput,
  HostToolModelCompatibilityProfile,
} from "@spiritagent/api/tools";
import { detectSupportedImageFile } from "@spiritagent/workspace/image-file-support";
import {
  GENERATED_IMAGES_DIR,
  GENERATED_VIDEOS_DIR,
  generatedImageMarkdownRef,
  generatedVideoMarkdownRef,
} from "@spiritagent/workspace/managed-generated-asset";
import { detectSupportedVideoFile } from "@spiritagent/workspace/video-file-support";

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

export async function saveGeneratedImage(
  spiritDataDir: string,
  request: HostGeneratedImageSaveRequest,
): Promise<HostGeneratedImageFile> {
  const imageType = detectGeneratedImageType(request.mediaType, request.data);
  const outputDir = path.join(spiritDataDir, GENERATED_IMAGES_DIR);
  await mkdir(outputDir, { recursive: true });

  const filePath = path.join(outputDir, `${Date.now()}-${randomUUID()}${imageType.extension}`);
  await writeFile(filePath, request.data);
  return {
    path: filePath,
    mimeType: imageType.mimeType,
    markdownRef: generatedImageMarkdownRef(filePath),
  };
}

export async function saveGeneratedVideo(
  spiritDataDir: string,
  request: HostGeneratedVideoSaveRequest,
): Promise<HostGeneratedVideoFile> {
  const videoType = detectGeneratedVideoType(request.mediaType, request.data);
  const outputDir = path.join(spiritDataDir, GENERATED_VIDEOS_DIR);
  await mkdir(outputDir, { recursive: true });

  const filePath = path.join(outputDir, `${Date.now()}-${randomUUID()}${videoType.extension}`);
  await writeFile(filePath, request.data);
  return {
    path: filePath,
    mimeType: videoType.mimeType,
    markdownRef: generatedVideoMarkdownRef(filePath),
  };
}

export function detectGeneratedImageType(
  mediaType: string,
  bytes: Uint8Array,
): { extension: string; mimeType: string } {
  const normalizedMediaType = mediaType.toLowerCase().split(";", 1)[0]?.trim() ?? "";
  const preferredExtension = imageExtensionForMediaType(normalizedMediaType);
  if (preferredExtension && detectSupportedImageFile(`generated${preferredExtension}`, bytes)) {
    return {
      extension: preferredExtension,
      mimeType: mimeTypeForImageExtension(preferredExtension) ?? "image/png",
    };
  }

  for (const extension of [".png", ".jpg", ".webp", ".gif", ".bmp", ".ico"] as const) {
    const detected = detectSupportedImageFile(`generated${extension}`, bytes);
    if (detected) {
      return {
        extension: detected.extension,
        mimeType: detected.mimeType,
      };
    }
  }

  const fallbackExtension = preferredExtension ?? ".png";
  return {
    extension: fallbackExtension,
    mimeType: mimeTypeForImageExtension(fallbackExtension) ?? "image/png",
  };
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

function mimeTypeForImageExtension(extension: string): string | undefined {
  switch (extension) {
    case ".bmp":
      return "image/bmp";
    case ".gif":
      return "image/gif";
    case ".ico":
      return "image/x-icon";
    case ".jpg":
      return "image/jpeg";
    case ".png":
      return "image/png";
    case ".webp":
      return "image/webp";
    default:
      return undefined;
  }
}

export function detectGeneratedVideoType(
  mediaType: string,
  bytes: Uint8Array,
): { extension: string; mimeType: string } {
  const normalizedMediaType = mediaType.toLowerCase().split(";", 1)[0]?.trim() ?? "";
  const preferredExtension = videoExtensionForMediaType(normalizedMediaType);
  if (preferredExtension && detectSupportedVideoFile(`generated${preferredExtension}`, bytes)) {
    return {
      extension: preferredExtension,
      mimeType: mimeTypeForVideoExtension(preferredExtension) ?? "video/mp4",
    };
  }

  for (const extension of [".mp4", ".webm", ".mov", ".mpeg", ".mpg"] as const) {
    const detected = detectSupportedVideoFile(`generated${extension}`, bytes);
    if (detected) {
      return {
        extension: detected.extension,
        mimeType: detected.mimeType,
      };
    }
  }

  const fallbackExtension = preferredExtension ?? ".mp4";
  return {
    extension: fallbackExtension,
    mimeType: mimeTypeForVideoExtension(fallbackExtension) ?? "video/mp4",
  };
}

function videoExtensionForMediaType(mediaType: string): string | undefined {
  switch (mediaType) {
    case "video/mp4":
      return ".mp4";
    case "video/webm":
      return ".webm";
    case "video/quicktime":
      return ".mov";
    case "video/mpeg":
      return ".mpeg";
    default:
      return undefined;
  }
}

function mimeTypeForVideoExtension(extension: string): string | undefined {
  switch (extension) {
    case ".mp4":
      return "video/mp4";
    case ".webm":
      return "video/webm";
    case ".mov":
      return "video/quicktime";
    case ".mpeg":
    case ".mpg":
      return "video/mpeg";
    default:
      return undefined;
  }
}
