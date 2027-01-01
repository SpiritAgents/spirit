import { randomUUID } from "node:crypto";
import { realpath, link, mkdir, mkdtemp, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { buffer } from "node:stream/consumers";
import { expect, test } from "vitest";

import {
  GENERATED_IMAGES_DIR,
  GENERATED_VIDEOS_DIR,
  openGeneratedMediaFile,
  resolveGeneratedMediaPath,
} from "./generated-media.js";

const imageBytes = Buffer.from("GIF89a");
const videoBytes = Buffer.from([0x1a, 0x45, 0xdf, 0xa3]);

test("streams only generated files with the matching media kind, signature and directory", async ({
  onTestFinished,
}) => {
  const dataDir = await realpath(await mkdtemp(path.join(tmpdir(), "generated-media-")));
  onTestFinished(() => rm(dataDir, { recursive: true, force: true }));
  const images = path.join(dataDir, GENERATED_IMAGES_DIR);
  const videos = path.join(dataDir, GENERATED_VIDEOS_DIR);
  await Promise.all([mkdir(images), mkdir(videos)]);
  const image = `${randomUUID()}.gif`;
  const video = `${randomUUID()}.webm`;
  await writeFile(path.join(images, image), imageBytes);
  await writeFile(path.join(videos, video), videoBytes);

  for (const [kind, name, bytes, mimeType] of [
    ["image", image, imageBytes, "image/gif"],
    ["video", video, videoBytes, "video/webm"],
  ] as const) {
    const directory = kind === "image" ? images : videos;
    const file = path.join(directory, name);
    expect(await resolveGeneratedMediaPath(dataDir, file)).toBe(file);
    const reference = file.replaceAll(path.sep, "/");
    expect(await resolveGeneratedMediaPath(dataDir, reference)).toBe(file);
    const traversal = `${directory}/../${path.basename(directory)}/${name}`;
    expect(await resolveGeneratedMediaPath(dataDir, traversal)).toBeUndefined();
    expect(await resolveGeneratedMediaPath(dataDir, path.join(dataDir, name))).toBeUndefined();
    const media = await openGeneratedMediaFile(dataDir, kind, name);
    expect(media).toMatchObject({ mimeType, size: bytes.length });
    // Replacing the directory entry must not change which bytes the checked stream delivers.

    await rename(file, path.join(dataDir, name));
    await writeFile(file, "replacement");
    expect(await buffer(media!.handle.createReadStream({ start: 0 }))).toEqual(bytes);
    expect(await openGeneratedMediaFile(dataDir, kind, name)).toBeUndefined();
  }

  await writeFile(path.join(videos, image), imageBytes);
  await writeFile(path.join(images, video), videoBytes);
  expect(await openGeneratedMediaFile(dataDir, "image", video)).toBeUndefined();
  expect(await openGeneratedMediaFile(dataDir, "video", image)).toBeUndefined();
  await writeFile(path.join(images, "preview.gif"), imageBytes);
  expect(await openGeneratedMediaFile(dataDir, "image", "preview.gif")).toBeUndefined();
});

test("rejects traversal, absolute paths, links and redirected generation directories", async ({
  onTestFinished,
}) => {
  const dataDir = await realpath(await mkdtemp(path.join(tmpdir(), "generated-media-")));
  onTestFinished(() => rm(dataDir, { recursive: true, force: true }));
  const root = path.join(dataDir, GENERATED_IMAGES_DIR);
  await mkdir(root);
  const name = `${randomUUID()}.gif`;
  const outside = path.join(dataDir, name);
  await writeFile(outside, imageBytes);
  for (const reference of [outside, `../${name}`, `..\\${name}`]) {
    expect(await openGeneratedMediaFile(dataDir, "image", reference)).toBeUndefined();
  }
  const candidate = path.join(root, name);
  await link(outside, candidate);
  expect(await openGeneratedMediaFile(dataDir, "image", name)).toBeUndefined();
  await rm(candidate);
  await symlink(outside, candidate);
  expect(await openGeneratedMediaFile(dataDir, "image", name)).toBeUndefined();
  await rename(root, path.join(dataDir, "unused"));
  await symlink(dataDir, root, "dir");
  expect(await openGeneratedMediaFile(dataDir, "image", name)).toBeUndefined();
});
