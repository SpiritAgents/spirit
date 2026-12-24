import type { BrowserElementAttachment } from "./browser-element-attachment.js";
import {
  browserElementContextText,
  scanBrowserElementWireBlocks,
} from "./browser-element-wire-text.js";
import type { PrDiffAttachment } from "./pr-diff-attachment.js";
import {
  parsePrDiffWireMeta,
  prDiffContextText,
  scanPrDiffWireBlocks,
} from "./pr-diff-wire-text.js";
import type { GitCommitAttachment } from "./git-commit-attachment.js";
import {
  deriveGitCommitSubject,
  gitCommitContextText,
  scanGitCommitWireBlocks,
} from "./git-commit-wire-text.js";
import type { FileSnippetAttachment } from "./file-snippet-attachment.js";
import {
  parseFileSnippetLinePart,
  scanFileSnippetWireBlocks,
  fileSnippetContextText,
} from "./file-snippet-wire-text.js";
import type { TerminalSnippetAttachment } from "./terminal-snippet-attachment.js";
import {
  parseTerminalSnippetLinePart,
  scanTerminalSnippetWireBlocks,
  terminalSnippetContextText,
} from "./terminal-snippet-wire-text.js";
import type { MessageQuoteAttachment } from "./message-quote-attachment.js";
import { messageQuoteContextText, scanMessageQuoteWireBlocks } from "./message-quote-wire-text.js";
import { scanSkillWireBlocks, skillContextText } from "./skill-wire-text.js";
import {
  scanWorkspaceFileWireBlocks,
  workspaceFileContextText,
} from "./workspace-file-wire-text.js";
import {
  scanSessionReferenceWireBlocks,
  sessionReferenceContextText,
} from "./session-reference-wire-text.js";

export { browserElementContextText };
export { fileSnippetContextText };
export { prDiffContextText };
export { gitCommitContextText };
export { terminalSnippetContextText };
export { messageQuoteContextText };
export { skillContextText };
export { workspaceFileContextText };
export { sessionReferenceContextText };

import type { RichSegment } from "@spiritagent/api/composer";

export type { RichSegment };

export type ActiveWorkspaceFileReferenceQuery = {
  start: number;
  end: number;
  raw: string;
};

export type ActiveSkillSlashQuery = {
  start: number;
  end: number;
  raw: string;
};

export function normalizeWorkspaceFilePath(path: string): string {
  return path.replace(/\\/gu, "/");
}

export function workspaceFilePlainToken(path: string): string {
  return `@${normalizeWorkspaceFilePath(path)}`;
}

export function plainTextLength(seg: RichSegment): number {
  if (seg.kind === "text") {
    return seg.value.length;
  }
  if (seg.kind === "workspaceFile") {
    return workspaceFilePlainToken(seg.path).length;
  }
  return 0;
}

export function emptySegments(): RichSegment[] {
  return [{ kind: "text", value: "" }];
}

export function mergeAdjacentTextSegments(segs: RichSegment[]): RichSegment[] {
  const out: RichSegment[] = [];
  for (const seg of segs) {
    if (seg.kind === "text") {
      const prev = out[out.length - 1];
      if (prev?.kind === "text") {
        prev.value += seg.value;
      } else {
        out.push({ ...seg });
      }
    } else {
      out.push(seg);
    }
  }
  return out.length > 0 ? out : emptySegments();
}

export function segmentsToPlainText(segs: RichSegment[]): string {
  return segs
    .map((s) => {
      if (s.kind === "text") {
        return s.value;
      }
      if (s.kind === "workspaceFile") {
        return workspaceFilePlainToken(s.path);
      }
      return "";
    })
    .join("");
}

/** True when composer has no user-visible text (incl. lone `<br>` newlines, not intentional line breaks). */
export function isComposerPlainEmpty(plain: string): boolean {
  if (plain.length === 0) {
    return true;
  }
  const withoutNewlines = plain.replace(/\r?\n/g, "");
  if (withoutNewlines.length === 0) {
    return true;
  }
  return /^[\t \u00a0]*$/u.test(withoutNewlines);
}

export function normalizeComposerPlain(plain: string): string {
  return isComposerPlainEmpty(plain) ? "" : plain;
}

export function segmentsToAttachments(segs: RichSegment[]): BrowserElementAttachment[] {
  return segs
    .filter((s): s is Extract<RichSegment, { kind: "element" }> => s.kind === "element")
    .map((s) => s.attachment);
}

export function hasSkillSegment(segs: RichSegment[]): boolean {
  return segs.some((s) => s.kind === "skill");
}

export function isLiteralComposerDraft(segments: readonly RichSegment[]): boolean {
  return segments.some((segment) => segment.kind === "text" && segment.literal);
}

export function hasInlineAttachmentChipSegments(segs: RichSegment[]): boolean {
  return segs.some(
    (segment) =>
      segment.kind === "element" ||
      segment.kind === "prDiff" ||
      segment.kind === "gitCommit" ||
      segment.kind === "terminalSnippet" ||
      segment.kind === "fileSnippet" ||
      segment.kind === "messageQuote" ||
      segment.kind === "workspaceFile" ||
      segment.kind === "sessionReference",
  );
}

export function extractComposerChipMetadata(segs: RichSegment[]): {
  referencedWorkspaceFilePaths: string[];
  skillChipAliases: string[];
} {
  const referencedWorkspaceFilePaths: string[] = [];
  const skillChipAliases: string[] = [];
  const seenPaths = new Set<string>();
  const seenSkills = new Set<string>();

  for (const seg of segs) {
    if (seg.kind === "workspaceFile") {
      const normalized = normalizeWorkspaceFilePath(seg.path);
      const key = normalized.toLowerCase();
      if (seenPaths.has(key)) {
        continue;
      }
      seenPaths.add(key);
      referencedWorkspaceFilePaths.push(normalized);
      continue;
    }
    if (seg.kind === "skill" && !seenSkills.has(seg.alias)) {
      seenSkills.add(seg.alias);
      skillChipAliases.push(seg.alias);
    }
  }

  return { referencedWorkspaceFilePaths, skillChipAliases };
}

type SeparatorSegmentClass = "text" | "inlineChip" | "block" | "quote";

function classifySegmentForSeparator(kind: RichSegment["kind"]): SeparatorSegmentClass {
  switch (kind) {
    case "text":
      return "text";
    case "element":
    case "prDiff":
      return "block";
    case "messageQuote":
      return "quote";
    case "terminalSnippet":
    case "fileSnippet":
    case "gitCommit":
    case "workspaceFile":
    case "sessionReference":
    case "skill":
      return "inlineChip";
  }
}

const NON_TEXT_SEPARATOR_TABLE: Record<
  Exclude<SeparatorSegmentClass, "text">,
  Record<Exclude<SeparatorSegmentClass, "text">, string>
> = {
  block: { block: "\n\n", inlineChip: "\n", quote: "\n" },
  inlineChip: { block: "\n", inlineChip: "\n", quote: "\n" },
  quote: { block: "\n", inlineChip: "\n", quote: "\n" },
};

/** Separator between serialized parts; avoids extra blank lines around inline chips. */
export function messageSegmentSeparator(prev: RichSegment, next: RichSegment): string {
  const prevClass = classifySegmentForSeparator(prev.kind);
  const nextClass = classifySegmentForSeparator(next.kind);

  if (prevClass === "text" && nextClass === "text") {
    return "";
  }
  if (prevClass === "text") {
    return prev.kind === "text" && prev.value.endsWith("\n\n") ? "" : "\n";
  }
  if (nextClass === "text") {
    return next.kind === "text" && next.value ? "\n" : "";
  }

  return NON_TEXT_SEPARATOR_TABLE[prevClass][nextClass];
}

export function segmentsToMessageText(segs: RichSegment[]): string {
  const merged = mergeAdjacentTextSegments(segs);
  let out = "";
  for (let i = 0; i < merged.length; i++) {
    const seg = merged[i]!;
    const piece =
      seg.kind === "text"
        ? seg.value
        : seg.kind === "workspaceFile"
          ? workspaceFileContextText(seg.path)
          : seg.kind === "sessionReference"
            ? sessionReferenceContextText(seg.path, seg.title, seg.content ?? "", seg.sessionId)
            : seg.kind === "skill"
              ? skillContextText(seg.alias)
              : seg.kind === "prDiff"
                ? prDiffContextText(seg.attachment)
                : seg.kind === "gitCommit"
                  ? gitCommitContextText(seg.attachment)
                  : seg.kind === "terminalSnippet"
                    ? terminalSnippetContextText(seg.attachment)
                    : seg.kind === "fileSnippet"
                      ? fileSnippetContextText(seg.attachment)
                      : seg.kind === "messageQuote"
                        ? messageQuoteContextText(seg.attachment)
                        : browserElementContextText(seg.attachment);
    if (seg.kind === "text" && !piece) continue;

    if (!out) {
      out = piece;
      continue;
    }
    const prev = merged[i - 1]!;
    out += messageSegmentSeparator(prev, seg) + piece;
  }
  return out;
}

/** Trim one structural newline adjacent to an element block for inline bubble display. */
export function trimMessageTextAroundElements(
  value: string,
  opts: { afterElement?: boolean; beforeElement?: boolean },
): string {
  let v = value;
  if (opts.afterElement) {
    v = v.replace(/^\n/, "");
  }
  if (opts.beforeElement) {
    v = v.replace(/\n$/, "");
  }
  return v;
}

export function segmentsEqual(a: RichSegment[], b: RichSegment[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((seg, i) => {
    const other = b[i];
    if (seg.kind !== other.kind) return false;
    if (seg.kind === "text" && other.kind === "text") {
      return seg.value === other.value && seg.literal === other.literal;
    }
    if (seg.kind === "element" && other.kind === "element") {
      return seg.attachment.id === other.attachment.id;
    }
    if (seg.kind === "prDiff" && other.kind === "prDiff") {
      return seg.attachment.id === other.attachment.id;
    }
    if (seg.kind === "gitCommit" && other.kind === "gitCommit") {
      return seg.attachment.id === other.attachment.id;
    }
    if (seg.kind === "terminalSnippet" && other.kind === "terminalSnippet") {
      return seg.attachment.id === other.attachment.id;
    }
    if (seg.kind === "fileSnippet" && other.kind === "fileSnippet") {
      return seg.attachment.id === other.attachment.id;
    }
    if (seg.kind === "messageQuote" && other.kind === "messageQuote") {
      return seg.attachment.id === other.attachment.id;
    }
    if (seg.kind === "workspaceFile" && other.kind === "workspaceFile") {
      return seg.path === other.path;
    }
    if (seg.kind === "sessionReference" && other.kind === "sessionReference") {
      return seg.path === other.path && seg.title === other.title;
    }
    if (seg.kind === "skill" && other.kind === "skill") {
      return seg.alias === other.alias;
    }
    return false;
  });
}

export function syncSegmentsFromExternalValue(segs: RichSegment[], value: string): RichSegment[] {
  if (!value) {
    return emptySegments();
  }
  const out: RichSegment[] = [];
  let textApplied = false;
  for (const seg of segs) {
    if (seg.kind !== "text") {
      out.push(seg);
    } else if (!textApplied) {
      out.push({ kind: "text", value });
      textApplied = true;
    }
  }
  if (!textApplied) {
    out.unshift({ kind: "text", value });
  }
  return mergeAdjacentTextSegments(out);
}

export type SegmentCaret = {
  segmentIndex: number;
  offset: number;
};

/** A boundary before a chip or after the last chip is a valid caret, even without text. */
export function insertSegmentAtCaret(
  segs: RichSegment[],
  caret: SegmentCaret,
  newSegment: RichSegment,
): { segments: RichSegment[]; caret: SegmentCaret } {
  const merged = mergeAdjacentTextSegments(segs);
  const index = Math.min(Math.max(caret.segmentIndex, 0), merged.length);
  const at = merged[index];
  if (at?.kind === "text") {
    return replaceTextRange(merged, index, caret.offset, caret.offset, newSegment);
  }

  const insertAt = at && caret.offset > 0 ? index + 1 : index;
  const prev = merged[insertAt - 1];
  const segments = mergeAdjacentTextSegments([
    ...merged.slice(0, insertAt),
    newSegment,
    ...merged.slice(insertAt),
  ]);
  if (newSegment.kind === "text") {
    const joinsPrevious = prev?.kind === "text";
    return {
      segments,
      caret: {
        segmentIndex: joinsPrevious ? insertAt - 1 : insertAt,
        offset: (joinsPrevious ? prev.value.length : 0) + newSegment.value.length,
      },
    };
  }
  return { segments, caret: { segmentIndex: insertAt + 1, offset: 0 } };
}

function replaceTextRange(
  segments: RichSegment[],
  index: number,
  start: number,
  end: number,
  replacement: RichSegment,
): { segments: RichSegment[]; caret: SegmentCaret } {
  const current = segments[index];
  if (current?.kind !== "text") {
    return { segments, caret: caretAtEnd(segments) };
  }
  const before = current.value.slice(0, start);
  const after = current.value.slice(end);
  const next = segments.slice(0, index);
  let caret: SegmentCaret;
  if (replacement.kind === "text") {
    const value = before + replacement.value + after;
    if (value) next.push({ kind: "text", value });
    caret = { segmentIndex: index, offset: before.length + replacement.value.length };
  } else {
    if (before) next.push({ kind: "text", value: before });
    next.push(replacement);
    caret = { segmentIndex: next.length, offset: 0 };
    if (after) next.push({ kind: "text", value: after });
  }
  next.push(...segments.slice(index + 1));
  return { segments: next.length ? next : emptySegments(), caret };
}

/** Plain-text offset (UTF-16 code units) for file-reference / insert-at-cursor APIs. */
export function caretToPlainTextOffset(segments: RichSegment[], caret: SegmentCaret): number {
  const merged = mergeAdjacentTextSegments(segments);
  let offset = 0;
  const index = Math.min(Math.max(caret.segmentIndex, 0), merged.length);
  for (let i = 0; i < index; i++) {
    offset += plainTextLength(merged[i]!);
  }
  const at = merged[index];
  if (at?.kind === "text") {
    offset += Math.min(Math.max(caret.offset, 0), at.value.length);
  }
  return offset;
}

export function plainTextOffsetToCaret(segments: RichSegment[], offset: number): SegmentCaret {
  const merged = mergeAdjacentTextSegments(segments);
  let remaining = Math.max(0, offset);

  for (let i = 0; i < merged.length; i++) {
    const seg = merged[i]!;
    const len = plainTextLength(seg);
    if (seg.kind === "text") {
      if (remaining <= len) {
        return { segmentIndex: i, offset: remaining };
      }
      remaining -= len;
      continue;
    }
    if (seg.kind === "workspaceFile") {
      if (remaining < len) {
        if (remaining === 0) {
          return { segmentIndex: i, offset: 0 };
        }
        const trailing = merged[i + 1];
        if (trailing?.kind === "text") {
          return { segmentIndex: i + 1, offset: 0 };
        }
        return { segmentIndex: i + 1, offset: 0 };
      }
      if (remaining === len) {
        const trailing = merged[i + 1];
        if (trailing?.kind === "text") {
          return { segmentIndex: i + 1, offset: 0 };
        }
        return { segmentIndex: i + 1, offset: 0 };
      }
      remaining -= len;
      continue;
    }
  }

  return caretAtEnd(merged);
}

// A chip can have zero plain-text width. Resolve the whole query in its text
// segment so a trigger immediately after a chip stays on the correct side.
export function replaceComposerQueryInSegments(
  segs: RichSegment[],
  query: ActiveWorkspaceFileReferenceQuery | ActiveSkillSlashQuery,
  replacement: RichSegment,
): { segments: RichSegment[]; caret: SegmentCaret } {
  const merged = mergeAdjacentTextSegments(segs);
  let offset = 0;
  for (const [index, segment] of merged.entries()) {
    const end = offset + plainTextLength(segment);
    if (segment.kind === "text" && query.start >= offset && query.end <= end) {
      return replaceTextRange(merged, index, query.start - offset, query.end - offset, replacement);
    }
    offset = end;
  }
  const caret = caretAtEnd(merged);
  return replacement.kind === "text"
    ? { segments: merged, caret }
    : insertSegmentAtCaret(merged, caret, replacement);
}

export function replaceWorkspaceFileReferenceInSegments(
  segs: RichSegment[],
  query: ActiveWorkspaceFileReferenceQuery,
  path: string,
) {
  return replaceComposerQueryInSegments(segs, query, {
    kind: "workspaceFile",
    path: normalizeWorkspaceFilePath(path),
  });
}

export function replaceSessionReferenceInSegments(
  segs: RichSegment[],
  query: ActiveWorkspaceFileReferenceQuery,
  session: { path: string; title: string; content?: string; sessionId?: string },
) {
  return replaceComposerQueryInSegments(segs, query, { ...session, kind: "sessionReference" });
}

export function replaceSkillSlashQueryInSegments(
  segs: RichSegment[],
  query: ActiveSkillSlashQuery,
  replacement: string,
  finalize = false,
): { segments: RichSegment[]; caret: SegmentCaret } {
  const after = segmentsToPlainText(segs).charAt(query.end);
  const needsSpace = finalize && replacement && !replacement.endsWith(" ") && !/\s/u.test(after);
  return replaceComposerQueryInSegments(segs, query, {
    kind: "text",
    value: needsSpace ? replacement + " " : replacement,
  });
}

export function caretAtEnd(segs: RichSegment[]): SegmentCaret {
  const merged = mergeAdjacentTextSegments(segs);
  const lastIndex = merged.length - 1;
  const last = merged[lastIndex];
  if (last?.kind === "text") {
    return { segmentIndex: lastIndex, offset: last.value.length };
  }
  return { segmentIndex: lastIndex + 1, offset: 0 };
}

export type MessageContentPart =
  | { kind: "text"; value: string }
  | { kind: "element"; tagName: string; url: string; outerHtml: string }
  | {
      kind: "prDiff";
      prUrl: string;
      filename: string;
      lineStart: number;
      lineEnd: number;
      status: PrDiffAttachment["status"];
      diffText: string;
    }
  | {
      kind: "gitCommit";
      oid: string;
      subject: string;
      author: string;
      authoredAt: string;
      fullMessage: string;
    }
  | {
      kind: "terminalSnippet";
      terminalName: string;
      lineStart: number;
      lineEnd: number;
      selectedText: string;
    }
  | {
      kind: "fileSnippet";
      filePath: string;
      lineStart: number;
      lineEnd: number;
      selectedText: string;
    }
  | { kind: "messageQuote"; selectedText: string }
  | { kind: "workspaceFile"; path: string }
  | { kind: "sessionReference"; path: string; title: string; sessionId?: string }
  | { kind: "skill"; alias: string };

type ParsedWireBlock = {
  index: number;
  length: number;
  part: MessageContentPart;
};

function findWireBlocks(content: string): ParsedWireBlock[] {
  const blocks: ParsedWireBlock[] = [];

  for (const block of scanBrowserElementWireBlocks(content)) {
    const outerHtml = block.outerHtml;
    const firstTag = outerHtml ? (/<(\w[\w-]*)/.exec(outerHtml)?.[1] ?? "element") : "element";
    blocks.push({
      index: block.index,
      length: block.length,
      part: { kind: "element", tagName: firstTag, url: block.pageUrl, outerHtml },
    });
  }

  for (const block of scanPrDiffWireBlocks(content)) {
    const parsed = parsePrDiffWireMeta(block.meta);
    if (!parsed) {
      continue;
    }
    blocks.push({
      index: block.index,
      length: block.length,
      part: {
        kind: "prDiff",
        prUrl: block.prUrl,
        filename: parsed.filename,
        lineStart: parsed.lineStart,
        lineEnd: parsed.lineEnd,
        status: parsed.status,
        diffText: block.diffText,
      },
    });
  }

  for (const block of scanGitCommitWireBlocks(content)) {
    blocks.push({
      index: block.index,
      length: block.length,
      part: {
        kind: "gitCommit",
        oid: block.oid,
        subject: deriveGitCommitSubject(block.fullMessage),
        author: block.author,
        authoredAt: block.authoredAt,
        fullMessage: block.fullMessage,
      },
    });
  }

  for (const block of scanTerminalSnippetWireBlocks(content)) {
    const lines = parseTerminalSnippetLinePart(block.meta);
    if (!lines) {
      continue;
    }
    blocks.push({
      index: block.index,
      length: block.length,
      part: {
        kind: "terminalSnippet",
        terminalName: block.terminalName,
        lineStart: lines.lineStart,
        lineEnd: lines.lineEnd,
        selectedText: block.selectedText,
      },
    });
  }

  for (const block of scanFileSnippetWireBlocks(content)) {
    const lines = parseFileSnippetLinePart(block.meta);
    if (!lines) {
      continue;
    }
    blocks.push({
      index: block.index,
      length: block.length,
      part: {
        kind: "fileSnippet",
        filePath: block.filePath,
        lineStart: lines.lineStart,
        lineEnd: lines.lineEnd,
        selectedText: block.selectedText,
      },
    });
  }

  for (const block of scanMessageQuoteWireBlocks(content)) {
    blocks.push({
      index: block.index,
      length: block.length,
      part: { kind: "messageQuote", selectedText: block.selectedText },
    });
  }

  for (const block of scanWorkspaceFileWireBlocks(content)) {
    blocks.push({
      index: block.index,
      length: block.length,
      part: { kind: "workspaceFile", path: block.path },
    });
  }

  for (const block of scanSessionReferenceWireBlocks(content)) {
    blocks.push({
      index: block.index,
      length: block.length,
      part: {
        kind: "sessionReference",
        path: block.path,
        title: block.title || block.path,
        ...(block.sessionId ? { sessionId: block.sessionId } : {}),
      },
    });
  }

  for (const block of scanSkillWireBlocks(content)) {
    blocks.push({
      index: block.index,
      length: block.length,
      part: { kind: "skill", alias: block.alias },
    });
  }

  blocks.sort((left, right) => left.index - right.index);
  return blocks;
}

function pushPlainTextPart(parts: MessageContentPart[], text: string): void {
  if (text) {
    parts.push({ kind: "text", value: text });
  }
}

export function parseMessageContentParts(content: string): MessageContentPart[] {
  if (!content) {
    return [];
  }

  const blocks = findWireBlocks(content);
  if (blocks.length === 0) {
    return [{ kind: "text", value: content }];
  }

  const parts: MessageContentPart[] = [];
  let last = 0;
  for (const block of blocks) {
    if (block.index > last) {
      pushPlainTextPart(parts, content.slice(last, block.index));
    }
    parts.push(block.part);
    last = block.index + block.length;
  }
  if (last < content.length) {
    pushPlainTextPart(parts, content.slice(last));
  }
  return parts.length > 0 ? parts : [{ kind: "text", value: content }];
}

/** Rebuild composer segments from stored message content (e.g. message rewind). */
export function messageContentToRichSegments(content: string, idPrefix: string): RichSegment[] {
  const parts = parseMessageContentParts(content);
  if (parts.length === 0) {
    return content ? [{ kind: "text", value: content }] : emptySegments();
  }

  const segments: RichSegment[] = [];
  let elementIndex = 0;
  let prDiffIndex = 0;
  let gitCommitIndex = 0;
  let terminalSnippetIndex = 0;
  let fileSnippetIndex = 0;
  let messageQuoteIndex = 0;

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    const prev = i > 0 ? parts[i - 1]! : null;
    const next = i < parts.length - 1 ? parts[i + 1]! : null;

    if (part.kind === "element") {
      const attachment: BrowserElementAttachment = {
        id: `${idPrefix}-el-${elementIndex++}`,
        tagName: part.tagName,
        outerHtml: part.outerHtml,
        screenshotDataUrl: "",
        pageUrl: part.url,
      };
      segments.push({ kind: "element", attachment });
      continue;
    }

    if (part.kind === "prDiff") {
      const attachment: PrDiffAttachment = {
        id: `${idPrefix}-pr-${prDiffIndex++}`,
        prUrl: part.prUrl,
        filename: part.filename,
        lineStart: part.lineStart,
        lineEnd: part.lineEnd,
        diffText: part.diffText,
        status: part.status,
      };
      segments.push({ kind: "prDiff", attachment });
      continue;
    }

    if (part.kind === "gitCommit") {
      const attachment: GitCommitAttachment = {
        id: `${idPrefix}-git-${gitCommitIndex++}`,
        oid: part.oid,
        subject: part.subject,
        author: part.author,
        authoredAt: part.authoredAt,
        fullMessage: part.fullMessage,
      };
      segments.push({ kind: "gitCommit", attachment });
      continue;
    }

    if (part.kind === "terminalSnippet") {
      const attachment: TerminalSnippetAttachment = {
        id: `${idPrefix}-term-${terminalSnippetIndex++}`,
        terminalName: part.terminalName,
        lineStart: part.lineStart,
        lineEnd: part.lineEnd,
        selectedText: part.selectedText,
      };
      segments.push({ kind: "terminalSnippet", attachment });
      continue;
    }

    if (part.kind === "fileSnippet") {
      const attachment: FileSnippetAttachment = {
        id: `${idPrefix}-file-${fileSnippetIndex++}`,
        filePath: part.filePath,
        lineStart: part.lineStart,
        lineEnd: part.lineEnd,
        selectedText: part.selectedText,
      };
      segments.push({ kind: "fileSnippet", attachment });
      continue;
    }

    if (part.kind === "messageQuote") {
      const attachment: MessageQuoteAttachment = {
        id: `${idPrefix}-quote-${messageQuoteIndex++}`,
        selectedText: part.selectedText,
      };
      segments.push({ kind: "messageQuote", attachment });
      continue;
    }

    if (part.kind === "workspaceFile") {
      segments.push({ kind: "workspaceFile", path: part.path });
      continue;
    }

    if (part.kind === "sessionReference") {
      segments.push({
        kind: "sessionReference",
        path: part.path,
        title: part.title,
        ...(part.sessionId ? { sessionId: part.sessionId } : {}),
      });
      continue;
    }

    if (part.kind === "skill") {
      segments.push({ kind: "skill", alias: part.alias });
      continue;
    }

    const display = trimMessageTextAroundElements(part.value, {
      afterElement:
        prev?.kind === "element" ||
        prev?.kind === "prDiff" ||
        prev?.kind === "gitCommit" ||
        prev?.kind === "terminalSnippet" ||
        prev?.kind === "fileSnippet" ||
        prev?.kind === "messageQuote" ||
        prev?.kind === "workspaceFile" ||
        prev?.kind === "sessionReference" ||
        prev?.kind === "skill",
      beforeElement:
        next?.kind === "element" ||
        next?.kind === "prDiff" ||
        next?.kind === "gitCommit" ||
        next?.kind === "terminalSnippet" ||
        next?.kind === "fileSnippet" ||
        next?.kind === "messageQuote" ||
        next?.kind === "workspaceFile" ||
        next?.kind === "sessionReference" ||
        next?.kind === "skill",
    });
    if (display || segments.length === 0) {
      segments.push({ kind: "text", value: display });
    }
  }

  return mergeAdjacentTextSegments(segments.length > 0 ? segments : emptySegments());
}
