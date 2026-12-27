import { detectSupportedImageFile } from "@spiritagent/workspace";

import type { HostProviderAssetsAccessor } from "../provider-runtime.js";

// Formats every vision model accepts. An unsupported image in history fails every later request.
const MODEL_IMAGE_EXTENSIONS = [".png", ".jpg", ".gif", ".webp"] as const;

/** Tools can mislabel images, so trust the signature instead of the declared type. */
export async function saveToolOutputImage(
  assets: Pick<HostProviderAssetsAccessor, "save">,
  base64: string,
): Promise<string | undefined> {
  const bytes = Buffer.from(base64, "base64");
  for (const extension of MODEL_IMAGE_EXTENSIONS) {
    const image = detectSupportedImageFile(extension, bytes);
    if (image) return (await assets.save(bytes, image.mimeType)).id;
  }
  return undefined;
}
