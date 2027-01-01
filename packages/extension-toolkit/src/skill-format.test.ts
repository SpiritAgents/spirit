import assert from "node:assert/strict";
import { test } from "vitest";

import { splitSkillFrontmatter } from "./skill-format.js";

test("skill delimiters occupy entire lines and preserve following Markdown", () => {
  const raw = "\uFEFF---\r\nname: example\r\n--- extra\n ---\r\n---\n\r\nbody\r\n---\n";
  assert.deepEqual(splitSkillFrontmatter(raw), {
    frontmatter: "name: example\n--- extra\n ---",
    body: "\nbody\n---\n",
  });
  assert.deepEqual(splitSkillFrontmatter("---\n---"), { frontmatter: "", body: "" });
  assert.deepEqual(splitSkillFrontmatter("---\nx\r\n---"), { frontmatter: "x", body: "" });
});

test("partial skills and non-LF separators do not close frontmatter", () => {
  for (const raw of ["---", " ---\n---\n", "---\nname: a\n--", "---\na\r---\n", "---\n---\r"]) {
    assert.equal(splitSkillFrontmatter(raw), undefined);
  }
});
