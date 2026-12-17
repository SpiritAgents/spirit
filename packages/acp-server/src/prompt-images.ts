import { writeFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type * as schema from "@agentclientprotocol/sdk";

export interface ExtractedImages {
  paths: string[];
  cleanup: () => Promise<void>;
}

/** Only local file URIs are accepted. Inline base64 data without a URI needs a temporary file. */
export async function extractPromptImages(prompt: schema.ContentBlock[]): Promise<ExtractedImages> {
  const paths: string[] = [];
  let tempDir: string | undefined;

  for (const block of prompt) {
    if (block.type !== "image") {
      continue;
    }

    const image = block as schema.ImageContent;

    if (image.uri) {
      const uri = image.uri;
      if (uri.startsWith("file://")) {
        try {
          const filePath = fileURLToPath(uri);
          paths.push(filePath);
          continue;
        } catch {
          // Skip malformed file URIs.
        }
      }
      continue;
    }

    if (image.data) {
      if (!tempDir) {
        tempDir = await mkdtemp(path.join(tmpdir(), "acp-images-"));
      }
      const ext = mimeTypeToExt(image.mimeType);
      const filePath = path.join(tempDir, `image-${paths.length}${ext}`);
      await writeFile(filePath, Buffer.from(image.data, "base64"));
      paths.push(filePath);
    }
  }

  const cleanup = async (): Promise<void> => {
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
  };

  return { paths, cleanup };
}

function mimeTypeToExt(mimeType: string): string {
  switch (mimeType) {
    case "image/png":
      return ".png";
    case "image/jpeg":
      return ".jpg";
    case "image/gif":
      return ".gif";
    case "image/webp":
      return ".webp";
    case "image/svg+xml":
      return ".svg";
    default:
      return ".bin";
  }
}
