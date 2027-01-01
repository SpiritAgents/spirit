import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";

import { generatedMediaMarkdown } from "@spiritagent/provider";
import { closeSessionStore, openSessionStore } from "@spiritagent/sessions/store/session-store";
import { createHostProviderAssetsAccessor } from "../src/provider-runtime.js";
import { historyMedia } from "../src/runtime-factory/history-media.js";

it("round-trips generated image destinations through authorization and history capture", async ({
  onTestFinished,
}) => {
  const root = await mkdtemp(path.join(tmpdir(), "spirit-media-path-"));
  const data = path.join(root, "studio\\data");
  onTestFinished(async () => {
    closeSessionStore(data);
    await rm(root, { recursive: true, force: true });
  });
  const assets = createHostProviderAssetsAccessor(data);
  const bytes = Buffer.from("GIF89a");
  const image = await assets.save(bytes, "image/gif");
  const markdown = generatedMediaMarkdown("image", image.id);
  const reference = decodeURIComponent(markdown.slice(markdown.indexOf("(") + 1, -1));
  const { file } = await assets.resolveGeneratedAsset(reference, "image");
  expect(file).toBe(image.id);
  const sessionId = randomUUID();
  openSessionStore(data).createSession({ id: sessionId, workspaceRoot: root });
  const history = historyMedia(data, sessionId, assets, root, true);
  const snapshot = await history.persistUserMedia(reference, "image");
  expect(await readFile(snapshot)).toEqual(bytes);

  const traversal = reference.replace(
    "/generated-images/",
    "/generated-images/../generated-images/",
  );
  await expect(assets.resolveGeneratedAsset(traversal, "image")).rejects.toThrow(/outside/u);
  await expect(assets.readReferenceImage(traversal, file)).rejects.toThrow(/authorized/u);
});
