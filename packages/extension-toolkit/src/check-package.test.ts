import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, test } from "vitest";

import { checkDeclaredContributions, checkExtensionPackage } from "./check-package.js";
import type { MarketplaceInstructionContributionDeclarations } from "./contribution-files.js";

const fixtureDirs: string[] = [];

async function fixture(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "extension-toolkit-check-"));
  fixtureDirs.push(dir);
  for (const [relativePath, content] of Object.entries(files)) {
    const target = path.join(dir, ...relativePath.split("/"));
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content, "utf8");
  }
  return dir;
}

afterEach(async () => {
  await Promise.all(fixtureDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const VALID_SKILL = "---\nname: demo\ndescription: Demo skill.\n---\n\nDo the demo thing.\n";

test("bare package checks report invalid skills, MCP config, and active SVG content together", async () => {
  const dir = await fixture({
    "package.json": '{"name":"demo-ext","version":"1.0.0"}',
    "skills/demo/SKILL.md": "---\nname: other\ndescription: Mismatch.\n---\n\nBody.\n",
    "mcp.json": '{"servers":[]}',
    "icon.svg": '<svg><SCRIPT type="text/javascript">x</SCRIPT></svg>',
  });
  const findings = await checkExtensionPackage(dir);
  assert.deepEqual(findings.map(({ path }) => path).sort(), [
    "icon.svg",
    "mcp.json",
    "skills/demo/SKILL.md",
  ]);
});

test("declared contributions must match the packaged transports, hook events and skill names", async () => {
  const dir = await fixture({
    "mcp.json": '{"servers":{"demo":{"type":"stdio","command":"node"}}}',
    "hooks.json": '{"version":1,"hooks":{"sessionStart":[{"command":"start.sh"}]}}',
    "skills/demo/SKILL.md": VALID_SKILL,
  });
  const mismatches: MarketplaceInstructionContributionDeclarations[] = [
    { mcp: [{ name: "demo", transport: "http" }] },
    { hooks: [{ event: "sessionEnd" }] },
    { skills: [{ name: "missing" }] },
  ];
  for (const declaration of mismatches) {
    const [finding] = await checkDeclaredContributions(dir, declaration);
    assert.match(finding?.message ?? "", /presentation declarations must match package contents/);
  }
});

test("invalid or missing declared files identify the offending contribution", async () => {
  const dir = await fixture({
    "AGENTS.md": "   \n",
    "mcp.json": "{ not json",
    "skills/demo/SKILL.md": "---\nname: demo\n---\n",
  });
  const declarations: [MarketplaceInstructionContributionDeclarations, RegExp][] = [
    [{ mcp: [{ name: "demo", transport: "stdio" }] }, /mcp\.json is not valid JSON/],
    [{ hooks: [{ event: "sessionStart" }] }, /does not exist: hooks\.json/],
    [{ rules: { displayName: {}, summary: {} } }, /AGENTS\.md must not be empty/],
    [{ skills: [{ name: "demo" }] }, /no valid skills/],
  ];
  for (const [declaration, error] of declarations) {
    const [finding] = await checkDeclaredContributions(dir, declaration);
    assert.match(finding?.message ?? "", error);
  }
});
