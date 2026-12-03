import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "vitest";

import { readHostFileSnapshot, restoreHostFileChanges } from "./file-rewind.js";

test("restoreHostFileChanges preserves $ replacement patterns verbatim during hunk rewind", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "spirit-file-rewind-dollar-"));

  try {
    const filePath = path.join(dir, "template.ts");
    const beforeContent = "const template = '$$ $& $` $\\' $1';\nconst unrelated = 1;\n";
    const afterContent = "const template = 'PLAIN';\nconst unrelated = 1;\n";

    await writeFile(filePath, beforeContent, "utf8");
    const before = await readHostFileSnapshot(filePath);

    await writeFile(filePath, afterContent, "utf8");
    const after = await readHostFileSnapshot(filePath);

    // Non-overlapping user edit forces hunk-based restoration instead of full-file restore.
    await writeFile(filePath, "const template = 'PLAIN';\nconst unrelated = 2;\n", "utf8");

    const result = await restoreHostFileChanges([
      {
        id: "change-1",
        kind: "edit_file",
        path: filePath,
        resolvedPath: filePath,
        toolName: "edit_file",
        request: {
          name: "edit_file",
          path: filePath,
          oldChars: beforeContent.length,
          newChars: afterContent.length,
        },
        before,
        after,
        createdAtUnixMs: Date.now(),
      },
    ]);

    assert.equal(result.restored, 1);
    assert.equal(result.skipped, 0);
    assert.deepEqual(result.warnings, []);
    assert.equal(
      await readFile(filePath, "utf8"),
      "const template = '$$ $& $` $\\' $1';\nconst unrelated = 2;\n",
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
