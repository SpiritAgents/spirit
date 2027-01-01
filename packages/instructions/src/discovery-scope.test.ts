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

test("concurrent skill discovery preserves 4-root shadowing precedence and preview truncation", async () => {
  const root = await mkdtemp(join(tmpdir(), "spirit-discovery-shadow-"));
  const workspaceRoot = join(root, "repo");
  const spiritDataDir = join(root, "spirit-data");
  const userAgentsDir = join(root, "user-agents");
  const context = { workspaceRoot, spiritDataDir, userAgentsDir };
  try {
    const roots = [
      { dir: join(workspaceRoot, WORKSPACE_SPIRIT_SKILLS_DIR), label: "workspaceSpirit" },
      { dir: join(workspaceRoot, ".agents", SKILLS_DIR_NAME), label: "workspaceAgents" },
      { dir: join(spiritDataDir, SKILLS_DIR_NAME), label: "user" },
      { dir: join(userAgentsDir, SKILLS_DIR_NAME), label: "userAgents" },
    ] as const;

    const longBody = [
      "Line 1 🙂\r",
      "Line 2\r",
      "Line 3",
      "Line 4",
      "Line 5",
      "Line 6",
      "Line 7",
      "Line 8",
      "Line 9 should not appear",
      "Line 10 should not appear",
    ].join("\n");

    for (const entry of roots) {
      const sharedDir = join(entry.dir, "shared-skill");
      await mkdir(sharedDir, { recursive: true });
      await writeFile(
        join(sharedDir, "SKILL.md"),
        `---\nname: shared-skill\ndescription: From ${entry.label}\n---\n${longBody}\n`,
      );
      if (entry.label !== "workspaceSpirit") {
        const lowerDir = join(entry.dir, "agents-wins");
        await mkdir(lowerDir, { recursive: true });
        await writeFile(
          join(lowerDir, "SKILL.md"),
          `---\nname: agents-wins\ndescription: From ${entry.label}\n---\n${"🙂".repeat(1300)}\n`,
        );
      }
    }

    const logs: string[] = [];
    const skills = await discoverSkillEntries(context, undefined, (msg) => logs.push(msg));
    const shared = skills.find((item) => item.source.name === "shared-skill");
    const agentsWins = skills.find((item) => item.source.name === "agents-wins");

    assert.equal(shared?.source.rootKind, "workspaceSpirit");
    assert.equal(shared?.source.description, "From workspaceSpirit");
    assert.equal(
      shared?.preview.excerpt,
      "Line 1 🙂\nLine 2\nLine 3\nLine 4\nLine 5\nLine 6\nLine 7\nLine 8",
    );
    assert.equal(agentsWins?.source.rootKind, "workspaceAgents");
    assert.equal([...(agentsWins?.preview.excerpt ?? "")].length, 1201);
    assert.ok(agentsWins?.preview.excerpt.endsWith("…"));
    assert.ok(logs.some((line) => line.includes("shadowed skill name=shared-skill")));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("rule previews count CRLF and astral characters once and mark only truncated lines", async () => {
  const root = await mkdtemp(join(tmpdir(), "spirit-rule-preview-"));
  const context = {
    workspaceRoot: root,
    spiritDataDir: join(root, "data"),
    userAgentsDir: join(root, "agents"),
  };
  try {
    const prefix = "a".repeat(1_197);
    for (const [content, excerpt] of [
      [`${prefix}\r\n🙂b\r\nmore`, `${prefix}\n🙂b`],
      [`${prefix}\r\n🙂bmore`, `${prefix}\n🙂b…`],
      [`${prefix}🙂b\nmore`, `${prefix}🙂b`],
      [`${prefix}ab🙂\r`, `${prefix}ab🙂`],
    ] as const) {
      await writeFile(join(root, "AGENTS.md"), content);
      const { entries, enabledRules } = await loadRuleDiscoveryResult(context);
      assert.equal(entries.find((entry) => entry.exists)?.preview?.excerpt, excerpt);
      assert.equal(enabledRules[0]?.content, content);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
