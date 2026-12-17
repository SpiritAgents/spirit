import assert from "node:assert/strict";
import { test } from "vitest";

import { detectPreviewableImageFile, detectSupportedImageFile } from "./image-file-support.js";
import { isBinaryTextFileBuffer, workspaceTextFileResultFromBuffer } from "./workspace-files.js";

const GIF_HEADER = Buffer.from("GIF89a", "ascii");

const WEBP_HEADER = Buffer.from([
  ...Buffer.from("RIFF", "ascii"),
  0x00,
  0x00,
  0x00,
  0x00,
  ...Buffer.from("WEBP", "ascii"),
]);

test("workspaceTextFileResultFromBuffer returns image for validated gif and webp", () => {
  const gif = workspaceTextFileResultFromBuffer(GIF_HEADER, "anim.gif");
  assert.equal(gif.image?.mimeType, "image/gif");
  assert.equal(gif.binary, undefined);

  const webp = workspaceTextFileResultFromBuffer(WEBP_HEADER, "photo.webp");
  assert.equal(webp.image?.mimeType, "image/webp");
  assert.equal(webp.binary, undefined);
});

test("workspaceTextFileResultFromBuffer returns binary when image extension mismatches signature", () => {
  const result = workspaceTextFileResultFromBuffer(Buffer.from("not a png", "utf8"), "icon.png");
  assert.equal(result.binary, true);
  assert.equal(result.image, undefined);
  assert.equal(result.text, "");
});

test("SVG files are editable text and must have an SVG root to preview", () => {
  const svg = Buffer.from('<?xml version="1.0"?>\n<!-- asset -->\n<svg viewBox="0 0 1 1"></svg>');
  const result = workspaceTextFileResultFromBuffer(svg, "vector.svg");
  assert.equal(result.text, svg.toString("utf8"));
  assert.equal(result.image, undefined);
  assert.equal(detectPreviewableImageFile("vector.svg", svg)?.mimeType, "image/svg+xml");
  assert.equal(detectPreviewableImageFile("vector.svg", Buffer.from("<html></html>")), undefined);
  assert.equal(detectPreviewableImageFile("vector.SVG", GIF_HEADER), undefined);
  assert.equal(detectSupportedImageFile("notes.txt", GIF_HEADER), undefined);
});

test("isBinaryTextFileBuffer tolerates multi-byte UTF-8 cut at the 8192-byte scan boundary", () => {
  // The first 8191 bytes are ASCII; byte 8192 starts "中" (3 bytes): the scan window cuts it in half.
  const text = `${"a".repeat(8191)}${"中文文本".repeat(64)}`;
  const buffer = Buffer.from(text, "utf8");
  assert.ok(buffer.length > 8192);
  assert.equal(buffer.subarray(0, 8192).toString("utf8").includes("\uFFFD"), true);

  assert.equal(isBinaryTextFileBuffer(buffer), false);
  const result = workspaceTextFileResultFromBuffer(buffer, "notes.txt");
  assert.equal(result.binary, undefined);
  assert.equal(result.text, text);
});

test("isBinaryTextFileBuffer flags invalid UTF-8 and truncated whole files", () => {
  assert.equal(isBinaryTextFileBuffer(Buffer.from([0x61, 0xff, 0xfe, 0x62])), true);
  // A complete file ending in a partial UTF-8 sequence is invalid.
  const truncated = Buffer.from("中", "utf8").subarray(0, 2);
  assert.equal(isBinaryTextFileBuffer(truncated), true);
});
