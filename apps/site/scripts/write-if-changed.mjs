import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

/**
 * Writes `content` to `filePath` only when the file does not exist or its bytes
 * differ, preserving mtimes for downstream incremental builds.
 */
export function writeFileIfChanged(filePath, content, encoding = "utf8") {
  const buffer = Buffer.isBuffer(content) ? content : Buffer.from(content, encoding);
  try {
    const existing = readFileSync(filePath);
    if (existing.equals(buffer)) {
      return false;
    }
  } catch (error) {
    if (error?.code !== "ENOENT") {
      throw error;
    }
  }
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, buffer);
  return true;
}
