import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";

import { NodeHostToolService } from "./tools.js";

test("MCP paths require read approval for generated images unless revalidated as model references", async () => {
  const root = await mkdtemp(join(tmpdir(), "spirit-mcp-generated-"));
  try {
    const workspaceRoot = join(root, "workspace");
    const spiritDataDir = join(root, "data");
    const directory = join(spiritDataDir, "generated-images");
    await mkdir(workspaceRoot);
    await mkdir(directory, { recursive: true });
    const image = join(directory, randomUUID() + ".png");
    await writeFile(
      image,
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Zp1cAAAAASUVORK5CYII=",
        "base64",
      ),
    );
    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    const reference = await service.authorizeReadFilePath(image, true);
    assert.equal(reference.decision.kind, "allowed");
    assert.equal(reference.canonicalPath, await realpath(image));
    const ordinary = await service.authorizeReadFilePath(image);
    assert.equal(ordinary.decision.kind, "need-approval");
    assert.equal(ordinary.decision.approval.kind, "read_path");
    await writeFile(image, "invalid");
    assert.equal((await service.authorizeReadFilePath(image, true)).decision.kind, "need-approval");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
