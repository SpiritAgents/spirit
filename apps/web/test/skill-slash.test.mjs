import assert from "node:assert/strict";
import { test } from "vitest";

import { buildSlashActions, currentComposerSuggestionQuery } from "@spiritagent/ui/composer";

function queryAt(text, cursor = text.length) {
  return currentComposerSuggestionQuery([{ kind: "text", value: text }], text, cursor);
}

test("buildSlashActions matches side via btw search alias", () => {
  const suggestions = buildSlashActions("/btw", []);
  const side = suggestions.find((item) => item.kind === "side-chat");
  assert.ok(side);
  assert.equal(side.alias, "/side");
});

test("the closest standalone trigger owns the text up to the caret", () => {
  const input = "see @src/foo.ts then /export session";
  assert.deepEqual(queryAt(input, 8), { start: 4, end: 8, raw: "@src" });
  assert.equal(queryAt(input, 15)?.raw, "@src/foo.ts");
  assert.equal(queryAt(input)?.raw, "/export session");
  assert.equal(queryAt("/fork @one two")?.raw, "@one two");
  assert.equal(queryAt("aaa\n/")?.raw, "/");
  assert.equal(queryAt("me@example.test"), undefined);
  assert.equal(queryAt("src/file.ts"), undefined);
  assert.equal(queryAt("/fork", 0), undefined);
});

test("punctuation, line breaks and an empty first word end composer queries", () => {
  for (const text of [
    " /，Okay",
    "/comp、下一句",
    "@文件。继续",
    "@one,more",
    "/ ",
    "@  file",
    "/ab\ncd",
    "@file\tname",
  ]) {
    assert.equal(queryAt(text), undefined, text);
  }
  assert.equal(queryAt("@.config/foo-test.ts")?.raw, "@.config/foo-test.ts");
  assert.equal(queryAt("/，Okay", 1)?.raw, "/");
});

test("space-separated action names resolve to their original aliases", () => {
  const skills = [{ id: "s", name: "review-change_set", enabled: true }];
  assert.equal(buildSlashActions("/review  change s", skills)[0]?.alias, "/review-change_set");
  assert.equal(buildSlashActions("/export　se")[0]?.alias, "/export-session");
  assert.deepEqual(buildSlashActions("/export-session "), []);
});

test("skill aliases and formatted titles both resolve to the original skill", () => {
  const skills = [
    { id: "s", name: "huggingface-mcp", enabled: true },
    { id: "disabled", name: "huggingface-cli", enabled: false },
  ];
  for (const query of ["/huggingface", "/Hugging  Face", "/hugging face mcp"]) {
    const actions = buildSlashActions(query, skills);
    assert.equal(actions.length, 1);
    assert.equal(actions[0].name, "Hugging Face MCP");
    assert.equal(actions[0].alias, "/huggingface-mcp");
  }
});

test("isCompactSlashComposerSegments matches chip-only compact composer", async () => {
  const { COMPACT_SLASH_ALIAS, isCompactSlashComposerRequest, isCompactSlashComposerSegments } =
    await import("@spiritagent/ui/composer");
  const { skillContextText } = await import("@spiritagent/ui/composer");

  assert.equal(
    isCompactSlashComposerSegments([{ kind: "skill", alias: COMPACT_SLASH_ALIAS }]),
    true,
  );
  assert.equal(
    isCompactSlashComposerSegments([
      { kind: "skill", alias: COMPACT_SLASH_ALIAS },
      { kind: "text", value: " extra" },
    ]),
    false,
  );
  assert.equal(
    isCompactSlashComposerSegments([
      { kind: "workspaceFile", path: "example.md" },
      { kind: "skill", alias: COMPACT_SLASH_ALIAS },
      { kind: "text", value: " " },
    ]),
    false,
  );
  assert.equal(isCompactSlashComposerRequest(COMPACT_SLASH_ALIAS, []), true);
  assert.equal(
    isCompactSlashComposerRequest(skillContextText(COMPACT_SLASH_ALIAS), [COMPACT_SLASH_ALIAS]),
    true,
  );
});
