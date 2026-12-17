import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished, test } from "vitest";

import { deleteHookEntry, listHookListItems, saveHookEntry } from "./config-crud.js";
import { loadHooksConfigFileAt } from "./loader.js";

async function fixture() {
  const spiritDataDir = await mkdtemp(join(tmpdir(), "spirit-hooks-crud-"));
  onTestFinished(() => rm(spiritDataDir, { recursive: true, force: true }));
  return {
    spiritDataDir,
    workspaceRoot: join(spiritDataDir, "workspace"),
    workspaceBinding: "none" as const,
  };
}

test("deleting a hook reindexes only its own scope and preserves the next entry", async () => {
  const ctx = { ...(await fixture()), workspaceBinding: "project" as const };
  const hook = { scope: "user", event: "preToolUse" } as const;
  const options = { command: "hooks/b.sh", timeout: 15, matcher: "grep", failClosed: true };
  await saveHookEntry(ctx, { ...hook, command: "hooks/a.sh" });
  await saveHookEntry(ctx, { ...hook, ...options });
  await saveHookEntry(ctx, { ...hook, scope: "workspace", command: "hooks/workspace.sh" });
  await deleteHookEntry(ctx, { ...hook, index: 0 });

  const config = loadHooksConfigFileAt(join(ctx.spiritDataDir, "hooks.json"));
  assert.deepEqual(config.hooks.preToolUse, [options]);
  assert.deepEqual(
    listHookListItems(ctx).map((item) => [item.scope, item.index, item.command]),
    [
      ["user", 0, "hooks/b.sh"],
      ["workspace", 0, "hooks/workspace.sh"],
    ],
  );
});

test("concurrent saveHookEntry calls in one process do not lose updates", async () => {
  const ctx = await fixture();
  const commands = Array.from({ length: 8 }, (_, index) => `hooks/${index}.sh`);
  await Promise.all(
    commands.map((command) =>
      saveHookEntry(ctx, { scope: "user", event: "submitPrompt", command }),
    ),
  );
  const config = loadHooksConfigFileAt(join(ctx.spiritDataDir, "hooks.json"));
  assert.deepEqual(config.hooks.submitPrompt?.map((entry) => entry.command).sort(), commands);
});

test("rejects unbound workspace writes and unknown events", async () => {
  const ctx = await fixture();
  await assert.rejects(
    saveHookEntry(ctx, { scope: "workspace", event: "preToolUse", command: "hooks/ws.sh" }),
    /bound workspace/i,
  );
  await assert.rejects(
    saveHookEntry(ctx, {
      scope: "user",
      event: "unknownEvent" as "preToolUse",
      command: "hooks/a.sh",
    }),
    /Unknown hook event/i,
  );
});

test("a corrupt file reads as empty but cannot be overwritten", async () => {
  const ctx = await fixture();
  const path = join(ctx.spiritDataDir, "hooks.json");
  await writeFile(path, "{broken");
  assert.deepEqual(loadHooksConfigFileAt(path).hooks, {});
  await assert.rejects(
    saveHookEntry(ctx, { scope: "user", event: "preToolUse", command: "hooks/new.sh" }),
    /Cannot modify hooks config/,
  );
  assert.equal(await readFile(path, "utf8"), "{broken");
});
