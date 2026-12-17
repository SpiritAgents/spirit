import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";

import { discoverSkillEntries, loadRuleDiscoveryResult } from "./discovery.js";
import { SKILLS_DIR_NAME, WORKSPACE_SPIRIT_SKILLS_DIR } from "./storage.js";

test("excluding workspace scope retains rules and skills from both user roots", async () => {
  const root = await mkdtemp(join(tmpdir(), "spirit-discovery-"));
  const workspaceRoot = join(root, "repo");
  const spiritDataDir = join(root, "spirit-data");
  const userAgentsDir = join(root, "user-agents");
  const context = { workspaceRoot, spiritDataDir, userAgentsDir };
  try {
    for (const [base, skills, name] of [
      [workspaceRoot, WORKSPACE_SPIRIT_SKILLS_DIR, "workspace"],
      [spiritDataDir, SKILLS_DIR_NAME, "user"],
      [userAgentsDir, SKILLS_DIR_NAME, "user-agents"],
    ] as const) {
      const dir = join(base, skills, name);
      await mkdir(dir, { recursive: true });
      await writeFile(join(base, "AGENTS.md"), name);
      await writeFile(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: Example\n---\n`);
    }

    const all = await loadRuleDiscoveryResult(context);
    assert.deepEqual(
      all.enabledRules.map((rule) => rule.content),
      ["workspace", "user", "user-agents"],
    );
    assert.ok(
      (await discoverSkillEntries(context)).some(({ source }) => source.scope === "workspace"),
    );

    const userOnly = { ...context, includeWorkspaceScope: false };
    const rules = await loadRuleDiscoveryResult(userOnly);
    assert.deepEqual(
      rules.enabledRules.map((rule) => rule.content),
      ["user", "user-agents"],
    );

    const skills = await discoverSkillEntries(userOnly);
    assert.deepEqual(
      Object.fromEntries(skills.map(({ source }) => [source.name, source.rootKind])),
      {
        user: "user",
        "user-agents": "userAgents",
      },
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
