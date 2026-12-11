import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

export default function setup() {
  const runRoot = mkdtempSync(path.join(tmpdir(), "spirit-workbench-vitest-data-"));
  process.env.SPIRIT_TEST_DATA_ROOT = runRoot;
  return () => {
    rmSync(runRoot, { recursive: true, force: true });
  };
}
