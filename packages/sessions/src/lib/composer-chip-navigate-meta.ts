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

export function cloneChipNavigateMeta(
  meta: readonly ComposerChipNavigateMeta[],
): ComposerChipNavigateMeta[] {
  return meta.map((item) => ({ ...item }));
}

export function spreadChipNavigateMeta(
  meta: readonly ComposerChipNavigateMeta[] | undefined,
): { chipNavigateMeta: ComposerChipNavigateMeta[] } | Record<string, never> {
  if (!meta || meta.length === 0) {
    return {};
  }
  return { chipNavigateMeta: cloneChipNavigateMeta(meta) };
}

export function parseChipNavigateMeta(value: unknown): ComposerChipNavigateMeta[] | undefined {
  if (!Array.isArray(value) || value.length === 0) {
    return undefined;
  }
  const parsed: ComposerChipNavigateMeta[] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null) {
      return undefined;
    }
    const kind = (item as { kind?: unknown }).kind;
    if (typeof kind !== "string" || !isNavigableComposerChipKind(kind)) {
      return undefined;
    }
    const next: ComposerChipNavigateMeta = { kind };
    const sourceTabId = (item as { sourceTabId?: unknown }).sourceTabId;
    if (typeof sourceTabId === "string" && sourceTabId.trim()) {
      next.sourceTabId = sourceTabId.trim();
    }
    if (kind === "workspaceFile" && (item as { isPlan?: unknown }).isPlan === true) {
      next.isPlan = true;
    }
    const quoteSessionId = (item as { quoteSessionId?: unknown }).quoteSessionId;
    if (typeof quoteSessionId === "string" && quoteSessionId.trim()) {
      next.quoteSessionId = quoteSessionId.trim();
    }
    const quoteMessageId = (item as { quoteMessageId?: unknown }).quoteMessageId;
    if (typeof quoteMessageId === "number" && Number.isFinite(quoteMessageId)) {
      next.quoteMessageId = quoteMessageId;
    }
    const quoteOrigin = (item as { quoteOrigin?: unknown }).quoteOrigin;
    if (quoteOrigin === "session" || quoteOrigin === "side-chat") {
      next.quoteOrigin = quoteOrigin;
    }
    parsed.push(next);
  }
  return parsed;
}
