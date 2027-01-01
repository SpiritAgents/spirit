import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "vitest";

import { product } from "@spiritagent/product";
import {
  createLocalVideoPreviews,
  readLocalImagePreviewDataUrl,
} from "../../electron/local-media-preview.ts";
import { createTempDir } from "./fixtures/temp-dir.mjs";

const frame = { frameTreeNodeId: 12, parent: null, origin: "file://" };
const bytes = Buffer.from("1a45dfa30102030405060708", "hex");

function request(url, range, initiatorOrigin = frame.origin) {
  const headers = range ? { Range: range } : {};
  return Object.assign(new Request(url, { headers }), { initiatorOrigin });
}

async function makeVideo() {
  const filePath = path.join(createTempDir(), "test clip #1.webm");
  await writeFile(filePath, bytes);
  return filePath;
}

test("local image IPC encodes validated bytes and rejects a mismatched signature", async () => {
  const file = path.join(createTempDir(), "preview.png");
  const png = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
  await writeFile(file, png);
  assert.equal(
    await readLocalImagePreviewDataUrl(file),
    `data:image/png;base64,${png.toString("base64")}`,
  );
  await writeFile(file, bytes);
  assert.equal(await readLocalImagePreviewDataUrl(file), null);
});

test("image previews preserve base64 groups and padding across file reads", async () => {
  const file = path.join(createTempDir(), "large.png");
  const png = Buffer.alloc(1024 * 1024 + 1, 0xa5);
  Buffer.from("89504e470d0a1a0a0000000d49484452", "hex").copy(png);
  png[png.length - 1] = 0xff;
  await writeFile(file, png);
  assert.equal(
    await readLocalImagePreviewDataUrl(file),
    `data:image/png;base64,${png.toString("base64")}`,
  );
});

test("video handles are opaque and scoped to the issuing top-level renderer", async () => {
  const file = await makeVideo();
  const videos = createLocalVideoPreviews();
  const url = await videos.register(file, frame);
  assert.equal(new URL(url).host, "local-video");
  assert.match(new URL(url).pathname.slice(1), /^[a-f0-9-]{36}$/);
  const details = {
    url,
    frame,
    initiatorOrigin: frame.origin,
    resourceType: "media",
  };
  assert.equal(videos.isAllowed(details), true);
  const other = { ...frame, frameTreeNodeId: 13 };
  assert.equal(videos.isAllowed({ ...details, frame: other }), false);
  assert.equal(videos.isAllowed({ ...details, frame: { ...frame, detached: true } }), false);
  assert.equal(videos.isAllowed({ ...details, frame: { ...frame, parent: frame } }), false);
  assert.equal(videos.isAllowed({ ...details, frame: null }), false);
  assert.equal(videos.isAllowed({ ...details, resourceType: "subFrame" }), false);
  for (const origin of [`${product.urlProtocol}://extension-ui`, "null", ""]) {
    assert.equal(videos.isAllowed({ ...details, initiatorOrigin: origin }), false);
    assert.equal((await videos.handle(request(url, undefined, origin))).status, 404);
  }
  for (const invalid of [
    url + "?path=other",
    `${product.urlProtocol}://local-video/${encodeURIComponent(file)}`,
  ]) {
    assert.equal((await videos.handle(request(invalid))).status, 404);
  }
});

test("bounded video registrations preserve recently used handles", async () => {
  const file = await makeVideo();
  const videos = createLocalVideoPreviews(2);
  const active = await videos.register(file, frame);
  const unused = await videos.register(file, frame);
  assert.notEqual(active, unused);
  const first = await videos.handle(request(active));
  await first.body.cancel();
  await videos.register(file, frame);
  assert.equal((await videos.handle(request(unused))).status, 404);
  const second = await videos.handle(request(active));
  assert.deepEqual(Buffer.from(await second.arrayBuffer()), bytes);
});

test("native video seeks revalidate the file and preserve byte range responses", async () => {
  const file = await makeVideo();
  const videos = createLocalVideoPreviews();
  const url = await videos.register(file, frame);
  const full = await videos.handle(request(url));
  assert.equal(full.status, 200);
  assert.equal(full.headers.get("Content-Type"), "video/webm");
  assert.deepEqual(Buffer.from(await full.arrayBuffer()), bytes);
  const seek = await videos.handle(request(url, "bytes=5-8"));
  assert.equal(seek.status, 206);
  assert.equal(seek.headers.get("Content-Range"), `bytes 5-8/${bytes.length}`);
  assert.deepEqual(Buffer.from(await seek.arrayBuffer()), bytes.subarray(5, 9));
  const invalid = await videos.handle(request(url, "bytes=100-"));
  assert.equal(invalid.status, 416);
  assert.equal(invalid.headers.get("Content-Range"), `bytes */${bytes.length}`);
  assert.equal(invalid.body, null);
  await writeFile(file, "not video");
  assert.equal((await videos.handle(request(url))).status, 404);
  assert.equal(await videos.register(file, frame), null);
});
