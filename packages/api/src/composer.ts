/** Runtime-neutral composer domain types and pure wire-block helpers. */

export type DesktopAgentMode = "agent" | "plan" | "ask" | "debug";

export function resolveDesktopAgentMode(input?: {
  agentMode?: DesktopAgentMode | string | undefined;
}): DesktopAgentMode {
  const mode = input?.agentMode;
  if (mode === "agent" || mode === "plan" || mode === "ask" || mode === "debug") {
    return mode;
  }
  return "agent";
}

export type QuoteChipOrigin = "session" | "side-chat";

export interface MessageQuoteAttachment {
  id: string;
  /** Selected conversation text frozen at insert time. */
  selectedText: string;
  /** Host-only: ID of the session the quoted message belongs to. Never sent to the agent. */
  sessionId?: string;
  /** Host-only: quoted message id. Never sent to the agent. */
  messageId?: number;
  /** Host-only: whether the quote came from a side-chat pane. Never sent to the agent. */
  origin?: QuoteChipOrigin;
}

export interface BrowserElementAttachment {
  id: string;
  tagName: string;
  outerHtml: string;
  screenshotDataUrl: string;
  pageUrl: string;
  /** Workspace tool tab that produced this chip; the wire block names it as the tab ID. */
  sourceTabId?: string;
}

export type PullRequestChipStatus = "open" | "merged" | "closed" | "draft";

export interface PrDiffAttachment {
  id: string;
  prUrl: string;
  filename: string;
  /** Unified diff new-side line numbers (gutter); frozen at insert time. */
  lineStart: number;
  lineEnd: number;
  /** Git diff-style snippet for the agent. */
  diffText: string;
  /** Frozen at insert time; drives chip colors only. */
  status: PullRequestChipStatus;
  /** Host-only: workspace tool tab that produced this chip. Never sent to the agent. */
  sourceTabId?: string;
}

export interface GitCommitAttachment {
  id: string;
  oid: string;
  subject: string;
  author: string;
  authoredAt: string;
  /** Raw commit message from git `%B` (subject line + optional body). */
  fullMessage: string;
  /** Host-only: workspace tool tab that produced this chip. Never sent to the agent. */
  sourceTabId?: string;
}

export interface TerminalSnippetAttachment {
  id: string;
  /** Display name frozen at insert time (tab title or default Terminal label). */
  terminalName: string;
  /** 1-based buffer line numbers from xterm selection. */
  lineStart: number;
  lineEnd: number;
  /** Raw selected terminal text for the agent. */
  selectedText: string;
  /** Host-only: workspace tool tab that produced this chip. Never sent to the agent. */
  sourceTabId?: string;
}

export interface FileSnippetAttachment {
  id: string;
  /** Workspace-relative or absolute file path frozen at insert time. */
  filePath: string;
  /** 1-based line numbers from Monaco selection; 0 when unknown (e.g. Markdown preview). */
  lineStart: number;
  lineEnd: number;
  /** Raw selected file text for the agent. */
  selectedText: string;
  /** Host-only: workspace tool tab that produced this chip. Never sent to the agent. */
  sourceTabId?: string;
}

export type RichSegment =
  | { kind: "text"; value: string }
  | { kind: "element"; attachment: BrowserElementAttachment }
  | { kind: "prDiff"; attachment: PrDiffAttachment }
  | { kind: "gitCommit"; attachment: GitCommitAttachment }
  | { kind: "terminalSnippet"; attachment: TerminalSnippetAttachment }
  | { kind: "fileSnippet"; attachment: FileSnippetAttachment }
  | { kind: "messageQuote"; attachment: MessageQuoteAttachment }
  | {
      kind: "workspaceFile";
      path: string;
      sourceTabId?: string;
      /** The reference was inserted as the session Plan file; UI-only, persisted via chipNavigateMeta. */
      isPlan?: boolean;
    }
  | { kind: "sessionReference"; path: string; title: string; content?: string; sessionId?: string }
  | { kind: "loop" }
  | { kind: "plan" }
  | { kind: "ask" }
  | { kind: "debug" }
  | { kind: "skill"; alias: string };

/** Host conversation snapshot attachment shape; structural subset of the desktop snapshot type. */
export type LocalFileAttachmentSnapshot = {
  path: string;
  name: string;
  isImage: boolean;
};

export interface ComposerLocalFileAttachmentView {
  id: string;
  path: string;
  name: string;
  isImage: boolean;
  previewDataUrl?: string | null;
}

/**
 * Shared fence-based wire format for composer chip attachments.
 *
 * Grammar:
 *   ```<info-line>
 *   <body>
 *   ```
 *
 * Closing fence must be on its own line. When body contains standalone fence
 * lines, the opener escalates to four backticks.
 */
export type ScannedChipWireBlock = {
  index: number;
  length: number;
  infoLine: string;
  body: string;
};

const OPEN_LINE_RE = /^(`{3,})(.*)$/u;

/** Serialize a chip wire block with typed info line and optional body. */
export function formatChipWireBlock(infoLine: string, body = ""): string {
  const needsEscalation = /^\s*```/m.test(body);
  const ticks = needsEscalation ? "````" : "```";
  return `${ticks}${infoLine}\n${body}\n${ticks}`;
}

/**
 * Scan content for chip wire blocks. Info line is the remainder of the opening
 * fence line after the backticks; body ends at a standalone closing fence line.
 */
export function scanChipWireBlocks(content: string): ScannedChipWireBlock[] {
  const blocks: ScannedChipWireBlock[] = [];
  let searchFrom = 0;

  while (searchFrom < content.length) {
    const openIndex = content.indexOf("```", searchFrom);
    if (openIndex === -1) {
      break;
    }

    const lineEnd = content.indexOf("\n", openIndex);
    if (lineEnd === -1) {
      break;
    }

    const openLine = content.slice(openIndex, lineEnd);
    const parsedOpen = OPEN_LINE_RE.exec(openLine);
    if (!parsedOpen) {
      searchFrom = openIndex + 3;
      continue;
    }

    const closeFence = parsedOpen[1] ?? "```";
    const infoLine = parsedOpen[2] ?? "";
    if (!infoLine) {
      searchFrom = openIndex + 3;
      continue;
    }

    let cursor = lineEnd + 1;
    const bodyLines: string[] = [];
    let closed = false;
    while (cursor <= content.length) {
      const nextLineEnd = content.indexOf("\n", cursor);
      const lineEndPos = nextLineEnd === -1 ? content.length : nextLineEnd;
      const line = content.slice(cursor, lineEndPos);
      if (line === closeFence) {
        const blockEnd = nextLineEnd === -1 ? content.length : nextLineEnd + 1;
        blocks.push({
          index: openIndex,
          length: blockEnd - openIndex,
          infoLine,
          body: bodyLines.join("\n"),
        });
        searchFrom = blockEnd;
        closed = true;
        break;
      }
      bodyLines.push(line);
      if (nextLineEnd === -1) {
        break;
      }
      cursor = nextLineEnd + 1;
    }

    if (!closed) {
      searchFrom = openIndex + 3;
    }
  }

  return blocks;
}

/** Format 1-based line range suffix for file/terminal info lines. */
export function formatLineRange(lineStart: number, lineEnd: number): string {
  const hasLines = lineStart > 0 && lineEnd > 0;
  if (!hasLines) {
    return "";
  }
  if (lineStart === lineEnd) {
    return `:${lineStart}`;
  }
  return `:${lineStart}-${lineEnd}`;
}

/**
 * Split a typed info payload into base path/name and optional line range,
 * parsing the range suffix from the right.
 */
export function splitInfoPayloadAndLineRange(payload: string): {
  payload: string;
  lineStart: number;
  lineEnd: number;
} | null {
  const rangeMatch = /:(\d+)(?:-(\d+))?$/u.exec(payload);
  if (!rangeMatch) {
    return { payload, lineStart: 0, lineEnd: 0 };
  }
  const lineStart = Number(rangeMatch[1]);
  const lineEnd = rangeMatch[2] !== undefined ? Number(rangeMatch[2]) : lineStart;
  const base = payload.slice(0, rangeMatch.index);
  if (!base) {
    return null;
  }
  return { payload: base, lineStart, lineEnd };
}

function formatSessionReferenceInfoLine(path: string, title: string, sessionId?: string): string {
  const normalized = path.replace(/\\/gu, "/").trim();
  const trimmedTitle = title.trim();
  const base = trimmedTitle ? `session:${normalized}\t${trimmedTitle}` : `session:${normalized}`;
  const normalizedSessionId = sessionId?.trim();
  return normalizedSessionId ? `${base}\tsession_id=${normalizedSessionId}` : base;
}

function parseSessionReferenceInfoLine(
  infoLine: string,
): { path: string; title: string; sessionId?: string } | null {
  if (!infoLine.startsWith("session:")) {
    return null;
  }
  const payload = infoLine.slice("session:".length);
  const [rawPath = "", ...metadata] = payload.split("\t");
  const path = rawPath.trim().replace(/\\/gu, "/");
  const rawSessionId = metadata.at(-1)?.startsWith("session_id=") ? metadata.pop() : undefined;
  const title = metadata.join("\t").trim();
  const sessionId = rawSessionId?.slice("session_id=".length).trim();
  if (!path) {
    return null;
  }
  return { path, title, ...(sessionId ? { sessionId } : {}) };
}

/** Wire-format session reference (Git Commit / Terminal style fence in user text). */
export function sessionReferenceContextText(
  path: string,
  title: string,
  content = "",
  sessionId?: string,
): string {
  return formatChipWireBlock(formatSessionReferenceInfoLine(path, title, sessionId), content);
}

export type ParsedSessionReferenceWireBlock = {
  index: number;
  length: number;
  path: string;
  title: string;
  content: string;
  sessionId?: string;
};

/** Scan wire text for session reference blocks. */
export function scanSessionReferenceWireBlocks(content: string): ParsedSessionReferenceWireBlock[] {
  return scanChipWireBlocks(content)
    .filter((block) => block.infoLine.startsWith("session:"))
    .map((block) => {
      const parsed = parseSessionReferenceInfoLine(block.infoLine);
      if (!parsed) {
        return null;
      }
      return {
        index: block.index,
        length: block.length,
        path: parsed.path,
        title: parsed.title,
        content: block.body,
        ...(parsed.sessionId ? { sessionId: parsed.sessionId } : {}),
      };
    })
    .filter((block): block is ParsedSessionReferenceWireBlock => block !== null);
}
