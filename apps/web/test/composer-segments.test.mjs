import assert from "node:assert/strict";
import { test } from "vitest";

import {
  currentComposerSuggestionQuery,
  emptySegments,
  extractComposerChipMetadata,
  insertSegmentAtCaret,
  isComposerPlainEmpty,
  normalizeComposerPlain,
  replaceSkillSlashQueryInSegments,
  replaceWorkspaceFileReferenceInSegments,
  segmentsToMessageText,
  segmentsToPlainText,
  syncSegmentsFromExternalValue,
  trimMessageTextAroundElements,
  messageContentToRichSegments,
  parseMessageContentParts,
} from "@spiritagent/ui/composer";
import {
  isCaretAtInlineChipRemovalPoint,
  normalizeCaretForInlineAttachmentChips,
  removeInlineChipAtRemovalPoint,
} from "@spiritagent/ui/composer";

const sampleAttachment = {
  id: "el-1",
  tagName: "img",
  outerHtml: '<img src="x">',
  screenshotDataUrl: "",
  pageUrl: "https://example.com",
};

test("segmentsToPlainText preserves whitespace around elements", () => {
  const segs = [
    { kind: "text", value: "hello " },
    { kind: "element", attachment: sampleAttachment },
    { kind: "text", value: " world" },
  ];
  assert.equal(segmentsToPlainText(segs), "hello  world");
});

test("segmentsToMessageText keeps document order", () => {
  const segs = [
    { kind: "text", value: "before" },
    { kind: "element", attachment: sampleAttachment },
    { kind: "text", value: "after" },
  ];
  const message = segmentsToMessageText(segs);
  assert.match(message, /^before/);
  assert.match(message, /```element:https:\/\/example\.com\n<img src="x">\n```/);
  assert.match(message, /after$/);
});

test("trimMessageTextAroundElements removes one structural newline after element", () => {
  assert.equal(trimMessageTextAroundElements("\nhi there", { afterElement: true }), "hi there");
  assert.equal(trimMessageTextAroundElements("hi there\n", { beforeElement: true }), "hi there");
});

test("insertSegmentAtCaret splits text and leaves trailing text segment", () => {
  const { segments, caret } = insertSegmentAtCaret(
    [{ kind: "text", value: "hello world" }],
    { segmentIndex: 0, offset: 5 },
    { kind: "element", attachment: sampleAttachment },
  );
  assert.deepEqual(segments, [
    { kind: "text", value: "hello" },
    { kind: "element", attachment: sampleAttachment },
    { kind: "text", value: " world" },
  ]);
  assert.equal(caret.segmentIndex, 2);
  assert.equal(caret.offset, 0);
});

test("parseMessageContentParts treats loose @path as plain text", () => {
  const parts = parseMessageContentParts("@apps/cli/src/main.rs hello");
  assert.deepEqual(parts, [{ kind: "text", value: "@apps/cli/src/main.rs hello" }]);
});

test("messageContentToRichSegments rebuilds workspace file chips from wire text", () => {
  const wire = segmentsToMessageText([
    { kind: "workspaceFile", path: "apps/cli/src/main.rs" },
    { kind: "text", value: " hello" },
  ]);
  const segments = messageContentToRichSegments(wire, "msg-file");
  assert.equal(segments.length, 2);
  assert.equal(segments[0]?.kind, "workspaceFile");
  assert.equal(segments[0]?.kind === "workspaceFile" && segments[0].path, "apps/cli/src/main.rs");
  assert.equal(segments[1]?.kind === "text" && segments[1].value, " hello");
});

test("messageContentToRichSegments rebuilds skill chips from wire text", () => {
  const wire = segmentsToMessageText([
    { kind: "skill", alias: "/create-skill" },
    { kind: "text", value: " hello" },
  ]);
  const segments = messageContentToRichSegments(wire, "msg-skill");
  assert.equal(segments.length, 2);
  assert.equal(segments[0]?.kind, "skill");
  assert.equal(segments[0]?.kind === "skill" && segments[0].alias, "/create-skill");
  assert.equal(segments[1]?.kind === "text" && segments[1].value, " hello");
});

test("parseMessageContentParts parses explicit workspace file and skill wire blocks", () => {
  const wire = segmentsToMessageText([
    { kind: "skill", alias: "/git-commit" },
    { kind: "text", value: " " },
    { kind: "workspaceFile", path: "README.md" },
    { kind: "text", value: " done" },
  ]);
  const parts = parseMessageContentParts(wire);
  assert.deepEqual(parts, [
    { kind: "skill", alias: "/git-commit" },
    { kind: "text", value: " \n" },
    { kind: "workspaceFile", path: "README.md" },
    { kind: "text", value: " done" },
  ]);
});

test("extractComposerChipMetadata collects workspace file and skill chip segments", () => {
  const metadata = extractComposerChipMetadata([
    { kind: "skill", alias: "/git-commit" },
    { kind: "text", value: " fix " },
    { kind: "workspaceFile", path: "src/App.tsx" },
    { kind: "workspaceFile", path: "src/App.tsx" },
  ]);
  assert.deepEqual(metadata, {
    referencedWorkspaceFilePaths: ["src/App.tsx"],
    skillChipAliases: ["/git-commit"],
  });
});

test("parseMessageContentParts does not treat URL path segments as skill chips", () => {
  const url = "https://example.com/cn/evals";
  const parts = parseMessageContentParts(url);
  assert.deepEqual(parts, [{ kind: "text", value: url }]);
});

test("messageContentToRichSegments rebuilds element chips from wire text", () => {
  const wire = segmentsToMessageText([
    { kind: "element", attachment: sampleAttachment },
    { kind: "text", value: "hello" },
  ]);
  const segments = messageContentToRichSegments(wire, "msg-1");
  assert.equal(segments.length, 2);
  assert.equal(segments[0]?.kind, "element");
  assert.equal(segments[1]?.kind === "text" && segments[1].value, "hello");
});

test("insertSegmentAtCaret adds trailing space after element at caret", () => {
  const { segments, caret } = insertSegmentAtCaret(
    [{ kind: "text", value: "" }],
    { segmentIndex: 0, offset: 0 },
    { kind: "element", attachment: sampleAttachment },
  );
  assert.deepEqual(segments, [
    { kind: "element", attachment: sampleAttachment },
    { kind: "text", value: " " },
  ]);
  assert.equal(caret.segmentIndex, 1);
  assert.equal(caret.offset, 1);
});

test("insertSegmentAtCaret preserves whitespace-only text after chip", () => {
  const { segments } = insertSegmentAtCaret(
    [
      { kind: "element", attachment: sampleAttachment },
      { kind: "text", value: "" },
    ],
    { segmentIndex: 1, offset: 0 },
    { kind: "text", value: "   " },
  );
  const textSeg = segments.find((s) => s.kind === "text");
  assert.equal(textSeg?.kind === "text" && textSeg.value, "   ");
});

test("syncSegmentsFromExternalValue clears all segments when value empty", () => {
  const synced = syncSegmentsFromExternalValue(
    [
      { kind: "text", value: "x" },
      { kind: "element", attachment: sampleAttachment },
    ],
    "",
  );
  assert.deepEqual(synced, [{ kind: "text", value: "" }]);
});

test("syncSegmentsFromExternalValue replaces text while keeping elements", () => {
  const synced = syncSegmentsFromExternalValue(
    [
      { kind: "text", value: "old" },
      { kind: "element", attachment: sampleAttachment },
    ],
    "new",
  );
  assert.deepEqual(synced, [
    { kind: "text", value: "new" },
    { kind: "element", attachment: sampleAttachment },
  ]);
});

test("insertSegmentAtCaret allows multiple skill chips with different aliases", () => {
  const base = [
    { kind: "skill", alias: "/git-commit" },
    { kind: "text", value: " " },
  ];
  const { segments } = insertSegmentAtCaret(
    base,
    { segmentIndex: 1, offset: 1 },
    {
      kind: "skill",
      alias: "/create-skill",
    },
  );
  assert.equal(segments.filter((s) => s.kind === "skill").length, 2);
});

test("segmentsToPlainText includes workspace file token", () => {
  const segs = [
    { kind: "text", value: "see " },
    { kind: "workspaceFile", path: "apps/desktop/index.html" },
    { kind: "text", value: " please" },
  ];
  assert.equal(segmentsToPlainText(segs), "see @apps/desktop/index.html please");
});

test("segmentsToMessageText serializes workspace file chip as wire block", () => {
  const message = segmentsToMessageText([
    { kind: "text", value: "fix " },
    { kind: "workspaceFile", path: "src/App.tsx" },
  ]);
  assert.match(message, /^fix \n```file:src\/App\.tsx\n\n```$/);
});

test("replaceSkillSlashQueryInSegments replaces mid-text slash token with finalized text", () => {
  const { segments, caret } = replaceSkillSlashQueryInSegments(
    [{ kind: "text", value: "see /log" }],
    { start: 4, end: 8, raw: "/log" },
    "/export-session",
    true,
  );
  assert.deepEqual(segments, [{ kind: "text", value: "see /export-session " }]);
  assert.equal(caret.segmentIndex, 0);
  assert.equal(caret.offset, 20);
});

test("replaceSkillSlashQueryInSegments keeps inline file chip when replacing nearby slash token", () => {
  const initial = [
    { kind: "workspaceFile", path: "src/foo.ts" },
    { kind: "text", value: " /git" },
  ];
  const plain = segmentsToPlainText(initial);
  const slashStart = plain.indexOf("/git");
  const slashEnd = slashStart + "/git".length;
  const { segments } = replaceSkillSlashQueryInSegments(
    initial,
    { start: slashStart, end: slashEnd, raw: "/git" },
    "",
  );
  assert.equal(
    segments.some((s) => s.kind === "workspaceFile"),
    true,
  );
  assert.deepEqual(
    segments.filter((s) => s.kind === "text"),
    [{ kind: "text", value: " " }],
  );
});

test("replaceWorkspaceFileReferenceInSegments inserts chip and caret after finalize space", () => {
  const { segments, caret } = replaceWorkspaceFileReferenceInSegments(
    [{ kind: "text", value: "@app" }],
    { start: 0, end: 4, raw: "@app" },
    "apps/desktop/index.html",
    true,
  );
  assert.deepEqual(segments, [
    { kind: "workspaceFile", path: "apps/desktop/index.html" },
    { kind: "text", value: " " },
  ]);
  assert.equal(caret.segmentIndex, 1);
  assert.equal(caret.offset, 1);
});

test("syncSegmentsFromExternalValue keeps workspace file chips", () => {
  const synced = syncSegmentsFromExternalValue(
    [
      { kind: "text", value: "old" },
      { kind: "workspaceFile", path: "src/foo.ts" },
    ],
    "new",
  );
  assert.deepEqual(synced, [
    { kind: "text", value: "new" },
    { kind: "workspaceFile", path: "src/foo.ts" },
  ]);
});

test("syncSegmentsFromExternalValue keeps typed @ tokens as plain text when no inline chips", () => {
  const synced = syncSegmentsFromExternalValue(emptySegments(), "see @README.md");
  assert.deepEqual(synced, [{ kind: "text", value: "see @README.md" }]);
});

test("isComposerPlainEmpty treats lone newline as empty", () => {
  assert.equal(isComposerPlainEmpty(""), true);
  assert.equal(isComposerPlainEmpty("\n"), true);
  assert.equal(isComposerPlainEmpty(" \n "), true);
  assert.equal(isComposerPlainEmpty("/"), false);
  assert.equal(isComposerPlainEmpty("a\n"), false);
  assert.equal(normalizeComposerPlain("\n"), "");
});

test("normalizeCaretForInlineAttachmentChips snaps caret on file chip", () => {
  const segs = [
    { kind: "workspaceFile", path: "src/App.tsx" },
    { kind: "text", value: " tail" },
  ];
  const snapped = normalizeCaretForInlineAttachmentChips(segs, {
    segmentIndex: 0,
    offset: 0,
  });
  assert.equal(snapped.segmentIndex, 1);
  assert.equal(snapped.offset, 1);
});

test("isCaretAtInlineChipRemovalPoint and removeInlineChipAtRemovalPoint", () => {
  const segs = [
    { kind: "text", value: "see " },
    { kind: "workspaceFile", path: "src/foo.ts" },
    { kind: "text", value: " please" },
  ];
  const caret = { segmentIndex: 2, offset: 0 };
  assert.equal(isCaretAtInlineChipRemovalPoint(segs, caret), true);
  const removed = removeInlineChipAtRemovalPoint(segs, caret);
  assert.deepEqual(removed?.segments, [{ kind: "text", value: "see  please" }]);
});

test("segmentsToMessageText serializes skill chip as wire block", () => {
  const message = segmentsToMessageText([
    { kind: "skill", alias: "/git-commit" },
    { kind: "text", value: " fix typo" },
  ]);
  assert.match(message, /^```skill:\/git-commit\n\n```\n fix typo$/);
});

test("segmentsToPlainText returns empty for skill chip", () => {
  const segs = [
    { kind: "skill", alias: "/git-commit" },
    { kind: "text", value: " extra" },
  ];
  assert.equal(segmentsToPlainText(segs), " extra");
});

test("removeInlineChipAtRemovalPoint strips double spacer after create-rule chip", () => {
  const removed = removeInlineChipAtRemovalPoint(
    [
      { kind: "skill", alias: "/create-rule" },
      { kind: "text", value: "  " },
    ],
    { segmentIndex: 1, offset: 0 },
  );
  assert.deepEqual(removed?.segments, [{ kind: "text", value: "" }]);
});

test("search never extends into or across an existing chip", () => {
  const file = { kind: "workspaceFile", path: "notes/first draft.md" };
  for (const segments of [
    [file],
    [{ kind: "text", value: "😀 " }, file, { kind: "text", value: " more" }],
    [
      { kind: "text", value: "@notes" },
      { kind: "skill", alias: "/review" },
      { kind: "text", value: " more" },
    ],
  ]) {
    const plain = segmentsToPlainText(segments);
    assert.equal(currentComposerSuggestionQuery(segments, plain, plain.length), undefined);
  }
});

test("applying a multiword result preserves emoji, chips and prose beyond the caret", () => {
  const file = { kind: "workspaceFile", path: "notes/first draft.md" };
  const segments = [file, { kind: "text", value: " 😀 @文件  一 后文" }];
  const text = segmentsToPlainText(segments);
  const query = currentComposerSuggestionQuery(segments, text, text.indexOf(" 后文"));
  assert.equal(query.raw, "@文件  一");
  const result = replaceWorkspaceFileReferenceInSegments(segments, query, "文件 一.md", true);
  assert.deepEqual(result.segments, [
    file,
    { kind: "text", value: " 😀 " },
    { kind: "workspaceFile", path: "文件 一.md" },
    { kind: "text", value: " 后文" },
  ]);
});
