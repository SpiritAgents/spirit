import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";

import {
  ensureBuiltInSkills,
  loadBuiltInState,
  noteBuiltInExtensionRemoved,
  noteBuiltInSkillRemoved,
} from "../index.js";

test("seeding preserves edits to built-in skills and respects explicit removals", async () => {
  const spiritDataDir = await mkdtemp(join(tmpdir(), "spirit-built-in-skill-removed-"));
  try {
    await ensureBuiltInSkills(spiritDataDir);
    const skillPath = join(spiritDataDir, "skills", "create-skill", "SKILL.md");
    const contents = await readFile(skillPath, "utf8");
    const edited = contents + "\nLocal customization";
    await writeFile(skillPath, edited);
    await ensureBuiltInSkills(spiritDataDir);
    assert.equal(await readFile(skillPath, "utf8"), edited);

    await noteBuiltInSkillRemoved(spiritDataDir, "create-skill");
    await rm(join(spiritDataDir, "skills", "create-skill"), { recursive: true, force: true });
    await ensureBuiltInSkills(spiritDataDir);

    await assert.rejects(() => readFile(skillPath, "utf8"), { code: "ENOENT" });
    const state = await loadBuiltInState(spiritDataDir);
    assert.ok(state.removedSkillNames.includes("create-skill"));
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
  }
});

test("concurrent built-in removal notes in one process do not lose updates", async () => {
  const spiritDataDir = await mkdtemp(join(tmpdir(), "spirit-built-in-state-concurrent-"));
  try {
    const skillNames = Array.from({ length: 6 }, (_, index) => `skill-${index}`);
    const extensionIds = Array.from({ length: 6 }, (_, index) => `built-in/extension-${index}`);
    await Promise.all([
      ...skillNames.map((name) => noteBuiltInSkillRemoved(spiritDataDir, name)),
      ...extensionIds.map((id) => noteBuiltInExtensionRemoved(spiritDataDir, id)),
      noteBuiltInExtensionRemoved(spiritDataDir, extensionIds[0]!.toUpperCase()),
    ]);
    assert.deepEqual(await loadBuiltInState(spiritDataDir), {
      removedSkillNames: skillNames,
      removedExtensionIds: extensionIds,
    });
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
  }
});
