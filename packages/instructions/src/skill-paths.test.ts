import assert from "node:assert/strict";
import { test } from "vitest";

import { lsToolDisplayPath, readFileToolDisplayBase } from "./skill-paths.js";

test("lsToolDisplayPath relativizes workspace paths, preserves external paths, and normalizes Windows separators", () => {
  const root = "/repo";
  assert.equal(lsToolDisplayPath("/repo/apps/", root, "Directory"), "apps/");
  assert.equal(lsToolDisplayPath("/repo", root, "Directory"), ".");
  assert.equal(lsToolDisplayPath("/tmp/foo", root, "Directory"), "/tmp/foo");
  assert.equal(lsToolDisplayPath("D:\\proj\\apps", "D:\\proj", "Directory"), "apps");
});

test("SKILL.md names survive streamed Markdown and structured read_file results", () => {
  const display = (skillMarkdownContent: string) =>
    readFileToolDisplayBase("skills/example/SKILL.md", "File", { skillMarkdownContent });
  const partial = "---\nname: create-rule\ndescription: Author rules";
  assert.equal(display(partial), "create-rule");
  assert.equal(display(JSON.stringify({ content: partial + "\n---\n## Goal\n" })), "create-rule");
});
