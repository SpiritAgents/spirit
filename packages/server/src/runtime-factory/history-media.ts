import { readFile, realpath } from "node:fs/promises";
import path from "node:path";
import {
  detectSupportedAudioFile,
  detectSupportedDocumentFile,
  detectSupportedImageFile,
  detectSupportedVideoFile,
  resolveWorkspaceFileReferencePath,
} from "@spiritagent/workspace";
import { openSessionStore } from "@spiritagent/sessions/store/session-store";
import { openGeneratedAttachment, type HostProviderAssetsAccessor } from "../provider-runtime.js";

const MODEL_IMAGE_EXTENSIONS = [".png", ".jpg", ".gif", ".webp"] as const;

export function historyMedia(
  dataDir: string,
  sessionId: string,
  assets: Pick<HostProviderAssetsAccessor, "readReferenceImage">,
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
      const { absolutePath: approved } = await resolveWorkspaceFileReferencePath(
        workspaceRoot,
        file,
      );
      let bytes: Uint8Array;
      if (kind === "image" && directOperation) {
        bytes = (await assets.readReferenceImage(file, approved)).bytes;
      } else {
        const generated =
          kind === "image" || kind === "video"
            ? await openGeneratedAttachment(dataDir, await realpath(dataDir), file, approved, kind)
            : undefined;
        if (generated) {
          try {
            bytes = await generated.handle.readFile();
          } finally {
            await generated.handle.close();
          }
        } else {
          bytes = await readFile(approved);
        }
      }
      const valid = {
        image: detectSupportedImageFile,
        video: detectSupportedVideoFile,
        audio: detectSupportedAudioFile,
        document: detectSupportedDocumentFile,
      }[kind](file, bytes);
      if (!valid) throw new Error(`Invalid ${kind} attachment: ${file}`);
      return save(bytes, path.extname(file));
    },
  };
}
