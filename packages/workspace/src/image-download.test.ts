import { randomUUID } from "node:crypto";
import { link, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { buffer } from "node:stream/consumers";
import { expect, test } from "vitest";
import { GENERATED_IMAGES_DIR } from "./generated-media.js";
import { openImageDownload, openMediaPreview } from "./media-preview.js";

test("only explicit downloads can stream an oversized generated image", async ({
  onTestFinished,
}) => {
  const root = await mkdtemp(path.join(tmpdir(), "media-download-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const directory = path.join(root, GENERATED_IMAGES_DIR);
  await mkdir(directory);
  const file = path.join(directory, randomUUID() + ".png");
  const bytes = Buffer.alloc(8 * 1024 * 1024 + 1);
  bytes.write("89504e470d0a1a0a", "hex");
  bytes[bytes.length - 1] = 42;
  await writeFile(file, bytes);
  expect(await openMediaPreview(file, "image")).toBeUndefined();
  const download = await openImageDownload(file, root);
  expect(download?.headers["Content-Length"]).toBe(String(bytes.length));
  expect((await buffer(download!.stream!)).equals(bytes)).toBe(true);
  expect(await openImageDownload(file, directory)).toBeUndefined();
  await link(file, path.join(directory, "alias.png"));
  expect(await openImageDownload(file, root)).toBeUndefined();
});
