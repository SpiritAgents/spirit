import assert from "node:assert/strict";
import { test } from "vitest";

import {
  lsToolDisplayPath,
  parseSkillNameFromMarkdown,
  readFileToolDisplayBase,
} from "./skill-paths.js";

test("lsToolDisplayPath relativizes workspace paths, preserves external paths, and normalizes Windows separators", () => {
  const root = "/Users/yu/Spirit";
  assert.equal(lsToolDisplayPath("/Users/yu/Spirit/apps", root, "Directory"), "apps");
  assert.equal(lsToolDisplayPath("/Users/yu/Spirit/apps/", root, "Directory"), "apps/");
  assert.equal(lsToolDisplayPath("/Users/yu/Spirit", root, "Directory"), ".");
  assert.equal(lsToolDisplayPath("/tmp/foo", root, "Directory"), "/tmp/foo");
  assert.equal(lsToolDisplayPath("", root, "Directory"), "Directory");
  assert.equal(lsToolDisplayPath("D:\\proj\\apps", "D:\\proj", "Directory"), "apps");
});

test("readFileToolDisplayBase extracts SKILL.md frontmatter name from raw markdown and JSON read_file output", () => {
  assert.equal(readFileToolDisplayBase("skills/foo/SKILL.md", "File"), "");
  const rawMarkdown = "---\nname: create-rule\ndescription: Author rules\n---\n## Goal\n";
  assert.equal(
    readFileToolDisplayBase("skills/create-rule/SKILL.md", "File", {
      skillMarkdownContent: rawMarkdown,
    }),
    "create-rule",
  );
  const jsonOutput = JSON.stringify({
    kind: "text",
    path: "skills/create-rule/SKILL.md",
    startLine: 1,
    endLine: 6,
    totalLines: 6,
    truncated: false,
    content: rawMarkdown,
  });
  assert.equal(
    readFileToolDisplayBase("skills/create-rule/SKILL.md", "File", {
      skillMarkdownContent: jsonOutput,
    }),
    "create-rule",
  );
  // Legacy `[read]` text output is no longer parsed.
  assert.equal(
    readFileToolDisplayBase("skills/create-rule/SKILL.md", "File", {
      skillMarkdownContent: "[read]\n     1 | ---\n     2 | name: create-rule\n     3 | ---\n",
    }),
    "",
  );
});

test("parseSkillNameFromMarkdown reads name before closing frontmatter delimiter", () => {
  assert.equal(
    parseSkillNameFromMarkdown("---\nname: llm-debug\ndescription: still streaming"),
    "llm-debug",
  );
});
