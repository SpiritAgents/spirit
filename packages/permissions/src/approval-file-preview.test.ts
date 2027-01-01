import assert from "node:assert/strict";
import type { Dirent } from "node:fs";
import { test, vi } from "vitest";

import {
  APPROVAL_FILE_PREVIEW_MAX_BYTES,
  buildApprovalFileContentPreview,
} from "./approval-file-preview.js";

const readdir = vi.hoisted(() => vi.fn<() => Promise<Pick<Dirent, "name" | "isDirectory">[]>>());
vi.mock("node:fs/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:fs/promises")>()),
  readdir,
}));

test("directory previews count UTF-8 names, slashes and separators against the exact byte limit", async () => {
  // A 255-byte name plus a separator takes 256 bytes. The last line has no
  // separator, leaving room for precisely one directory slash.
  const entries = Array.from({ length: APPROVAL_FILE_PREVIEW_MAX_BYTES / 256 }, (_, i) => ({
    name: "界".repeat(80) + String(i).padStart(15, "0"),
    isDirectory: () => i === 0,
  }));
  readdir.mockResolvedValueOnce(entries);
  const preview = await buildApprovalFileContentPreview("/workspace", "ls");
  assert.ok(preview);
  assert.equal(Buffer.byteLength(preview.content), APPROVAL_FILE_PREVIEW_MAX_BYTES);
  assert.ok(preview.content.startsWith(entries[0]!.name + "/\n"));

  entries[1]!.isDirectory = () => true;
  readdir.mockResolvedValueOnce(entries);
  assert.equal(await buildApprovalFileContentPreview("/workspace", "ls"), undefined);
});
