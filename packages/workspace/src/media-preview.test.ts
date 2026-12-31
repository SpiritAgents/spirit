import { once } from "node:events";
import { mkdtemp, rename, rm, writeFile, truncate } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { buffer } from "node:stream/consumers";
import { expect, test, onTestFinished } from "vitest";
import { openMediaPreview } from "./media-preview.js";

async function fixture(name: string, bytes: Buffer | string) {
  const dir = await mkdtemp(path.join(tmpdir(), "media-preview-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, name);
  await writeFile(file, bytes);
  return file;
}

test("image previews bind to the inspected file and cap buffered input", async () => {
  const content = '<svg xmlns="http://www.w3.org/2000/svg"></svg>';
  const file = await fixture("diagram #1.svg", content);
  const result = await openMediaPreview(file, "image");
  expect(result?.headers["Content-Type"]).toBe("image/svg+xml");
  await rename(file, file + ".old");
  await writeFile(file, "text");
  expect((await buffer(result!.stream!)).toString()).toBe(content);
  expect(await openMediaPreview(file, "image")).toBeUndefined();
  await writeFile(file, content);
  await truncate(file, 8 * 1024 * 1024 + 1);
  expect(await openMediaPreview(file, "image")).toBeUndefined();
});

test("full previews reject a body truncated after inspection", async () => {
  const file = await fixture("diagram.svg", "<svg></svg>");
  const preview = await openMediaPreview(file, "image");
  expect(preview?.status).toBe(200);
  await truncate(file, 5);
  await expect(buffer(preview!.stream!)).rejects.toThrow("Unexpected end of media file");
});

test("range previews reject premature EOF but allow truncation beyond the range", async () => {
  const file = await fixture("demo.webm", Buffer.from("1a45dfa30102030405060708", "hex"));
  const partial = await openMediaPreview(file, "video", "bytes=4-9");
  const complete = await openMediaPreview(file, "video", "bytes=4-6");
  expect(partial?.status).toBe(206);
  await truncate(file, 7);
  await expect(buffer(partial!.stream!)).rejects.toThrow("Unexpected end of media file");
  expect(await buffer(complete!.stream!)).toEqual(Buffer.from([1, 2, 3]));
});

test("a paused preview detects truncation after its first buffered chunk", async () => {
  const file = await fixture("demo.webm", Buffer.from("1a45dfa3", "hex"));
  await truncate(file, 1024 * 1024);
  const preview = await openMediaPreview(file, "video");
  const stream = preview!.stream!;
  await once(stream, "readable");
  await truncate(file, stream.readableLength);
  await expect(buffer(stream)).rejects.toThrow("Unexpected end of media file");
});

test("destroying an unread or pending preview closes it without a truncation error", async () => {
  const file = await fixture("demo.webm", Buffer.from("1a45dfa301020304", "hex"));
  const head = await openMediaPreview(file, "video");
  const seek = await openMediaPreview(file, "video", "bytes=4-");
  await truncate(file, 0);
  for (const stream of [head!.stream!, seek!.stream!]) {
    const closed = once(stream, "close");
    if (stream === seek!.stream) stream.read(0);
    stream.destroy();
    await closed;
    expect(stream.errored).toBeNull();
  }
});

test("seeks return exact, clipped, open and suffix byte ranges", async () => {
  const bytes = Buffer.from("1a45dfa30102030405060708", "hex");
  const file = await fixture("demo.webm", bytes);
  for (const [range, start, end] of [
    ["bytes=0-0", 0, 0],
    ["bytes=1-19", 1, 11],
    ["bytes=2-", 2, 11],
    ["bytes=-3", 9, 11],
    ["bytes=-50", 0, 11],
  ] as const) {
    const result = await openMediaPreview(file, "video", range);
    expect(result?.status).toBe(206);
    expect(result?.headers["Content-Range"]).toBe("bytes " + start + "-" + end + "/12");
    expect(await buffer(result!.stream!)).toEqual(bytes.subarray(start, end + 1));
  }
  for (const invalid of [
    "bytes=12-",
    "bytes=-0",
    "bytes=3-2",
    "bytes=0-1,5-6",
    "bytes=-",
    "bytes=1.5-",
  ]) {
    const result = await openMediaPreview(file, "video", invalid);
    expect(result?.status).toBe(416);
    expect(result?.headers["Content-Range"]).toBe("bytes */12");
    expect(result?.stream).toBeUndefined();
  }
  await writeFile(file, "GIF89a");
  expect(await openMediaPreview(file, "video")).toBeUndefined();
});
