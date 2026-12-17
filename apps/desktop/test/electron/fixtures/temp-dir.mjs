import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { onTestFinished } from "vitest";

export function createTempDir(prefix = "spirit-desktop-") {
  const dir = mkdtempDisposableSync(path.join(tmpdir(), prefix));
  onTestFinished(() => dir.remove());
  return dir.path;
}
