import { link, readFile, symlink, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";

import { createHostProviderAssetsAccessor } from "../src/provider-runtime.js";
import { executeResponse, scriptedRuntime } from "./runtime-fixture.js";
import { sessionFixture } from "./session-fixture.js";

it("captures a hard-linked chat image and replays it after its contents change", async () => {
  const fixture = await sessionFixture();
  const source = join(fixture.workspaceRoot, "source.png");
  const attachment = join(fixture.workspaceRoot, "attachment.png");
  const png = Buffer.from("iVBORw0KGgo=", "base64");
  await writeFile(source, png);
  await link(source, attachment);
  const { runtime, requests } = await scriptedRuntime(fixture, ["Reviewed.", "Recalled."]);

  expect((await runtime.submitUserTurn("Inspect", [attachment])).kind).toBe("completed");
  await writeFile(source, "replaced");
  expect((await runtime.submitUserTurn("Recall")).kind).toBe("completed");
  expect(JSON.stringify(requests.at(-1)?.messages)).toContain(png.toString("base64"));
});

it("rejects linked and redirected generated image paths in chat", async () => {
  const fixture = await sessionFixture();
  const assets = createHostProviderAssetsAccessor(fixture.dataDir);
  const image = await assets.save(Buffer.from("iVBORw0KGgo=", "base64"), "image/png");
  const copy = join(fixture.workspaceRoot, "copy.png");
  await link(image.id, copy);
  const { runtime, requests } = await scriptedRuntime(fixture, []);

  await expect(runtime.submitUserTurn("Inspect", [image.id])).rejects.toThrow(/supported image/u);
  await unlink(image.id);
  await symlink(copy, image.id);
  await expect(runtime.submitUserTurn("Inspect", [image.id])).rejects.toThrow(/authorized media/u);
  expect(requests).toHaveLength(0);
});

it("replays the image observed by read_file after replacement and worktree cleanup", async () => {
  const fixture = await sessionFixture();
  const file = join(fixture.workspaceRoot, "chart.png");
  const first = Buffer.from("iVBORw0KGgo=", "base64");
  const second = Buffer.concat([first, Buffer.from("changed")]);
  await writeFile(file, first);
  const { runtime, requests } = await scriptedRuntime(fixture, [
    executeResponse("inspect", 'return await tools.read_file({path:"chart.png"})'),
    "Reviewed.",
    "Compared.",
    "Continued.",
    "Recovered.",
  ]);

  expect((await runtime.submitUserTurn("Inspect")).kind).toBe("completed");
  const snapshot = runtime
    .history()
    .flatMap(({ content }) => content)
    .find((part) => part.type === "image");
  expect(snapshot).toBeDefined();
  await writeFile(file, second);
  expect((await runtime.submitUserTurn("Compare", [file])).kind).toBe("completed");
  await unlink(file);
  expect((await runtime.submitUserTurn("Continue")).kind).toBe("completed");
  const replay = JSON.stringify(requests.at(-1)?.messages);
  expect(replay).toContain(first.toString("base64"));
  expect(replay).toContain(second.toString("base64"));
  expect(await readFile(snapshot!.path)).toEqual(first);
  await writeFile(snapshot!.path, "corrupt");
  expect((await runtime.submitUserTurn("Recover")).kind).toBe("completed");
  const recovered = JSON.stringify(requests.at(-1)?.messages);
  expect(recovered).toContain("image unavailable");
  expect(recovered).toContain(second.toString("base64"));
});
