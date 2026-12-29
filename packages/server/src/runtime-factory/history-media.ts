import { readFile, realpath } from "node:fs/promises";
import path from "node:path";
import {
  GENERATED_IMAGES_DIR,
  GENERATED_VIDEOS_DIR,
  detectSupportedAudioFile,
  detectSupportedDocumentFile,
  detectSupportedImageFile,
  detectSupportedVideoFile,
  parseManagedGeneratedAssetReference,
  resolveWorkspaceFileReferencePath,
} from "@spiritagent/workspace";
import { openSessionStore } from "@spiritagent/sessions/store/session-store";
import type { HostProviderAssetsAccessor } from "../provider-runtime.js";

const MODEL_IMAGE_EXTENSIONS = [".png", ".jpg", ".gif", ".webp"] as const;

async function isGeneratedPath(dataDir: string, file: string) {
  const [directory] = path.relative(await realpath(dataDir), file).split(path.sep, 1);
  return directory === GENERATED_IMAGES_DIR || directory === GENERATED_VIDEOS_DIR;
}

export function historyMedia(
  dataDir: string,
  sessionId: string,
  assets: Pick<HostProviderAssetsAccessor, "read" | "readReferenceImage">,
  workspaceRoot: string,
  directOperation = false,
) {
  const save = (bytes: Uint8Array, extension: string) =>
    openSessionStore(dataDir).saveHistoryMedia(sessionId, bytes, extension);
  return {
    // Tools can mislabel inline images. Use only formats every vision model accepts.
    async persistToolOutputImage(base64: string): Promise<string | undefined> {
      const bytes = Buffer.from(base64, "base64");
      for (const extension of MODEL_IMAGE_EXTENSIONS) {
        if (detectSupportedImageFile(extension, bytes)) return save(bytes, extension);
      }
      return undefined;
    },
    async persistUserMedia(file: string, kind: "image" | "video" | "audio" | "document") {
      const managed = parseManagedGeneratedAssetReference(file);
      const approved = managed
        ? file
        : (await resolveWorkspaceFileReferencePath(workspaceRoot, file)).absolutePath;
      const bytes =
        kind === "image" &&
        (directOperation || managed || (await isGeneratedPath(dataDir, approved)))
          ? (await assets.readReferenceImage(file, approved)).bytes
          : managed
            ? (await assets.read({ id: file })).bytes
            : await readFile(approved);
      const name = managed?.basename ?? file;
      const valid = {
        image: detectSupportedImageFile,
        video: detectSupportedVideoFile,
        audio: detectSupportedAudioFile,
        document: detectSupportedDocumentFile,
      }[kind](name, bytes);
      if (!valid) throw new Error(`Invalid ${kind} attachment: ${file}`);
      return save(bytes, path.extname(name));
    },
  };
}
