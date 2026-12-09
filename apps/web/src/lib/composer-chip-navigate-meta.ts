import type { MessageContentPart, RichSegment } from "@spiritagent/ui/composer";
import type { QuoteChipOrigin } from "@spiritagent/ui/composer";

export type { QuoteChipOrigin };

export const NAVIGABLE_COMPOSER_CHIP_KINDS = [
  "skill",
  "workspaceFile",
  "fileSnippet",
  "sessionReference",
  "element",
  "gitCommit",
  "terminalSnippet",
  "prDiff",
  "messageQuote",
] as const;

export type NavigableComposerChipKind = (typeof NAVIGABLE_COMPOSER_CHIP_KINDS)[number];

/** Host-only per-chip fields aligned to navigable chips in document order. Never sent to the agent. */
export type ComposerChipNavigateMeta = {
  kind: NavigableComposerChipKind;
  sourceTabId?: string;
  /** workspaceFile chips only: the reference is the session Plan file (render + navigate as Plan). */
  isPlan?: boolean;
  quoteSessionId?: string;
  quoteMessageId?: number;
  quoteOrigin?: QuoteChipOrigin;
};

const NAVIGABLE_KIND_SET = new Set<string>(NAVIGABLE_COMPOSER_CHIP_KINDS);

export function isNavigableComposerChipKind(kind: string): kind is NavigableComposerChipKind {
  return NAVIGABLE_KIND_SET.has(kind);
}

export function isNavigableComposerChipSegment(
  segment: RichSegment,
): segment is Extract<RichSegment, { kind: NavigableComposerChipKind }> {
  return isNavigableComposerChipKind(segment.kind);
}

function cloneChipNavigateMeta(
  meta: readonly ComposerChipNavigateMeta[],
): ComposerChipNavigateMeta[] {
  return meta.map((item) => ({ ...item }));
}

function sourceTabIdFromSegment(segment: RichSegment): string | undefined {
  if (segment.kind === "workspaceFile") {
    return segment.sourceTabId?.trim() || undefined;
  }
  if (
    segment.kind === "element" ||
    segment.kind === "prDiff" ||
    segment.kind === "gitCommit" ||
    segment.kind === "terminalSnippet" ||
    segment.kind === "fileSnippet"
  ) {
    return segment.attachment.sourceTabId?.trim() || undefined;
  }
  return undefined;
}

function quoteFieldsFromSegment(
  segment: Extract<RichSegment, { kind: "messageQuote" }>,
): Pick<ComposerChipNavigateMeta, "quoteSessionId" | "quoteMessageId" | "quoteOrigin"> {
  const quoteSessionId = segment.attachment.sessionId?.trim() || undefined;
  const quoteMessageId =
    typeof segment.attachment.messageId === "number" &&
    Number.isFinite(segment.attachment.messageId)
      ? segment.attachment.messageId
      : undefined;
  const quoteOrigin =
    segment.attachment.origin === "session" || segment.attachment.origin === "side-chat"
      ? segment.attachment.origin
      : undefined;
  return {
    ...(quoteSessionId ? { quoteSessionId } : {}),
    ...(quoteMessageId !== undefined ? { quoteMessageId } : {}),
    ...(quoteOrigin ? { quoteOrigin } : {}),
  };
}

export function extractChipNavigateMeta(
  segments: readonly RichSegment[],
): ComposerChipNavigateMeta[] {
  const meta: ComposerChipNavigateMeta[] = [];
  for (const segment of segments) {
    if (!isNavigableComposerChipSegment(segment)) {
      continue;
    }
    const item: ComposerChipNavigateMeta = { kind: segment.kind };
    const sourceTabId = sourceTabIdFromSegment(segment);
    if (sourceTabId) {
      item.sourceTabId = sourceTabId;
    }
    if (segment.kind === "workspaceFile" && segment.isPlan === true) {
      item.isPlan = true;
    }
    if (segment.kind === "messageQuote") {
      Object.assign(item, quoteFieldsFromSegment(segment));
    }
    meta.push(item);
  }
  return meta;
}

function kindsAlign(
  chips: readonly { kind: string }[],
  meta: readonly ComposerChipNavigateMeta[],
): boolean {
  if (chips.length !== meta.length) {
    return false;
  }
  return chips.every((chip, index) => chip.kind === meta[index]?.kind);
}

export function applyChipNavigateMeta(
  segments: RichSegment[],
  meta: readonly ComposerChipNavigateMeta[] | undefined,
): RichSegment[] {
  if (!meta || meta.length === 0) {
    return segments;
  }
  const chips = segments.filter(isNavigableComposerChipSegment);
  if (!kindsAlign(chips, meta)) {
    return segments;
  }

  let chipIndex = 0;
  return segments.map((segment) => {
    if (!isNavigableComposerChipSegment(segment)) {
      return segment;
    }
    const item = meta[chipIndex++]!;
    return applyMetaToSegment(segment, item);
  });
}

function withTrackedAttachment<T extends { attachment: { sourceTabId?: string } }>(
  segment: T,
  sourceTabId: string | undefined,
): T {
  if (!sourceTabId) {
    return segment;
  }
  return {
    ...segment,
    attachment: { ...segment.attachment, sourceTabId },
  };
}

function applyMetaToSegment(
  segment: Extract<RichSegment, { kind: NavigableComposerChipKind }>,
  item: ComposerChipNavigateMeta,
): RichSegment {
  switch (segment.kind) {
    case "workspaceFile":
      return item.sourceTabId || item.isPlan === true
        ? {
            ...segment,
            ...(item.sourceTabId ? { sourceTabId: item.sourceTabId } : {}),
            ...(item.isPlan === true ? { isPlan: true } : {}),
          }
        : segment;
    case "messageQuote":
      return {
        ...segment,
        attachment: {
          ...segment.attachment,
          ...(item.quoteSessionId ? { sessionId: item.quoteSessionId } : {}),
          ...(item.quoteMessageId !== undefined ? { messageId: item.quoteMessageId } : {}),
          ...(item.quoteOrigin ? { origin: item.quoteOrigin } : {}),
        },
      };
    case "element":
    case "prDiff":
    case "gitCommit":
    case "terminalSnippet":
    case "fileSnippet":
      return withTrackedAttachment(segment, item.sourceTabId);
    default:
      return segment;
  }
}

export function navigablePartsFromMessageContent(
  parts: readonly MessageContentPart[],
): MessageContentPart[] {
  return parts.filter((part) => isNavigableComposerChipKind(part.kind));
}

export function alignChipNavigateMetaToParts(
  parts: readonly MessageContentPart[],
  meta: readonly ComposerChipNavigateMeta[] | undefined,
): ComposerChipNavigateMeta[] | undefined {
  if (!meta || meta.length === 0) {
    return undefined;
  }
  const chips = navigablePartsFromMessageContent(parts);
  if (!kindsAlign(chips, meta)) {
    return undefined;
  }
  return cloneChipNavigateMeta(meta);
}
