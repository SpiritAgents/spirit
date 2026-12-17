import assert from "node:assert/strict";
import { test } from "vitest";

import { currentWorkspaceFileReferenceQuery } from "@spiritagent/api/workspace-file-reference-query";

import {
  buildSkillSlashSuggestions,
  currentSkillSlashQueryAtCursor,
  skillSlashQueryKey,
} from "@spiritagent/ui/composer";

test("built-in slash suggestions are limited to thread actions", () => {
  assert.deepEqual(
    buildSkillSlashSuggestions("/", [])
      .map((item) => item.kind)
      .sort(),
    ["compact", "export-session", "fork", "side-chat"],
  );
});

test("buildSkillSlashSuggestions matches side via btw search alias", () => {
  const suggestions = buildSkillSlashSuggestions("/btw", []);
  const side = suggestions.find((item) => item.kind === "side-chat");
  assert.ok(side);
  assert.equal(side.name, "Side");
  assert.equal(side.alias, "/side");
});

test("buildSkillSlashSuggestions filters side by btw alias prefix", () => {
  const suggestions = buildSkillSlashSuggestions("/bt", []);
  assert.ok(suggestions.some((item) => item.kind === "side-chat"));
  assert.equal(
    buildSkillSlashSuggestions("/compact", []).some((item) => item.kind === "side-chat"),
    false,
  );
});

test("currentSkillSlashQueryAtCursor matches slash token in middle of text", () => {
  const input = "hello /git";
  const query = currentSkillSlashQueryAtCursor(input, Array.from(input).length);
  assert.deepEqual(query, {
    start: 6,
    end: 10,
    raw: "/git",
  });
});

test("currentSkillSlashQueryAtCursor matches leading slash token", () => {
  const input = "/fork";
  const query = currentSkillSlashQueryAtCursor(input, Array.from(input).length);
  assert.deepEqual(query, { start: 0, end: 5, raw: "/fork" });
});

test("currentSkillSlashQueryAtCursor rejects slash command followed by extra text", () => {
  assert.equal(
    currentSkillSlashQueryAtCursor("/fork extra", Array.from("/fork extra").length),
    undefined,
  );
  assert.equal(
    currentSkillSlashQueryAtCursor("hi /foo bar", Array.from("hi /foo bar").length),
    undefined,
  );
});

test("currentSkillSlashQueryAtCursor matches slash token after newline", () => {
  const input = "hello\n/side";
  const query = currentSkillSlashQueryAtCursor(input, Array.from(input).length);
  assert.deepEqual(query, {
    start: 6,
    end: 11,
    raw: "/side",
  });
});

test("currentSkillSlashQueryAtCursor matches lone slash on second line", () => {
  const input = "aaa\n/";
  const query = currentSkillSlashQueryAtCursor(input, Array.from(input).length);
  assert.deepEqual(query, {
    start: 4,
    end: 5,
    raw: "/",
  });
});

test("currentSkillSlashQueryAtCursor returns undefined when caret is outside slash token", () => {
  assert.equal(currentSkillSlashQueryAtCursor("hello world", 5), undefined);
});

test("skillSlashQueryKey is stable for the same query", () => {
  const query = { start: 1, end: 5, raw: "/git" };
  assert.equal(skillSlashQueryKey(query), "1\u00005\u0000/git");
});

test("slash and file-reference queries target different caret tokens", () => {
  const input = "see @src/foo.ts then /git";
  const fileCaret = Array.from("see @").length;
  const slashCaret = Array.from(input).length;
  const fileQuery = currentWorkspaceFileReferenceQuery(input, fileCaret);
  const slashQuery = currentSkillSlashQueryAtCursor(input, slashCaret);
  assert.ok(fileQuery?.raw.startsWith("@"));
  assert.equal(slashQuery?.raw, "/git");
  assert.notEqual(fileQuery?.raw, slashQuery?.raw);
});

test("buildSkillSlashSuggestions returns empty for undefined query", () => {
  assert.deepEqual(buildSkillSlashSuggestions(undefined, []), []);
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
