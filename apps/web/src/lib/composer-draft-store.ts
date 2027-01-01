import type { RichSegment } from "@spiritagent/ui/composer";
import { normalizeComposerPlain, segmentsToPlainText } from "@spiritagent/ui/composer";

export const COMPOSER_DRAFT_STORAGE_KEY = "spirit-desktop-composer-drafts-v2";

const STORE_VERSION = 2;
const MAX_DRAFT_ENTRIES = 200;

export interface ComposerDraftEntry {
  text: string;
  localFilePaths: string[];
  segments: RichSegment[];
  updatedAt: number;
}

interface ComposerDraftStoreFile {
  version: number;
  drafts: Record<string, ComposerDraftEntry>;
}

export interface ComposerDraftStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function normalizeComposerDraftKey(key: string): string {
  return key.trim();
}

function normalizeLocalFilePaths(paths: readonly string[]): string[] {
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const filePath of paths) {
    const trimmed = filePath.trim();
    if (!trimmed) {
      continue;
    }
    const slashPath = trimmed.replace(/\\/g, "/");
    const dedupeKey = slashPath.toLowerCase();
    if (seen.has(dedupeKey)) {
      continue;
    }
    seen.add(dedupeKey);
    normalized.push(slashPath);
  }
  return normalized;
}

function isPersistedRichSegment(value: unknown): value is RichSegment {
  if (typeof value !== "object" || value === null || !("kind" in value)) {
    return false;
  }
  const kind = (value as { kind?: unknown }).kind;
  if (kind === "text") {
    return typeof (value as { value?: unknown }).value === "string";
  }
  if (kind === "workspaceFile") {
    return typeof (value as { path?: unknown }).path === "string";
  }
  if (kind === "sessionReference") {
    return (
      typeof (value as { path?: unknown }).path === "string" &&
      typeof (value as { title?: unknown }).title === "string"
    );
  }
  if (kind === "skill") {
    return typeof (value as { alias?: unknown }).alias === "string";
  }
  if (
    kind === "element" ||
    kind === "prDiff" ||
    kind === "gitCommit" ||
    kind === "terminalSnippet" ||
    kind === "fileSnippet" ||
    kind === "messageQuote"
  ) {
    return (
      typeof (value as { attachment?: unknown }).attachment === "object" &&
      (value as { attachment?: unknown }).attachment !== null
    );
  }
  return false;
}

function normalizeDraftSegments(segments: unknown): RichSegment[] {
  if (!Array.isArray(segments)) {
    return [];
  }
  return segments.filter(isPersistedRichSegment);
}

export function hasMeaningfulDraftSegments(segments: readonly RichSegment[]): boolean {
  return segments.some((segment) => {
    if (segment.kind === "text") {
      return segment.value.trim().length > 0;
    }
    return true;
  });
}

function draftPlainText(segments: readonly RichSegment[]): string {
  return normalizeComposerPlain(segmentsToPlainText([...segments]));
}

function isComposerDraftEmpty(
  entry: Pick<ComposerDraftEntry, "localFilePaths" | "segments">,
): boolean {
  return (
    entry.localFilePaths.length === 0 &&
    !hasMeaningfulDraftSegments(entry.segments) &&
    !draftPlainText(entry.segments).trim()
  );
}

function isComposerDraftEntryEmpty(
  entry: Pick<ComposerDraftEntry, "localFilePaths" | "segments"> | undefined,
): boolean {
  return !entry || isComposerDraftEmpty(entry);
}

/** Prefer non-empty pane draft; fall back to the session draft when the pane draft is empty. */
export function resolvePaneComposerDraft(
  paneComposerDraftKey: string,
  sessionId: string,
  storage: ComposerDraftStorage | undefined = defaultStorage(),
): (ComposerDraftEntry & { fromShared?: true }) | undefined {
  const paneKey = normalizeComposerDraftKey(paneComposerDraftKey);
  const sessionKey = normalizeComposerDraftKey(sessionId);
  if (!storage || (!paneKey && !sessionKey)) {
    return undefined;
  }
  // Resolve both keys against the same document. A failed pane read still
  // allows the session lookup to retry storage independently.
  const file = paneKey ? tryReadStoreFile(storage) : undefined;
  const paneDraft = normalizeDraftEntry(file?.drafts[paneKey]);
  if (!isComposerDraftEntryEmpty(paneDraft)) {
    return paneDraft;
  }
  const sessionDraft = sessionKey
    ? normalizeDraftEntry((file ?? readStoreFile(storage)).drafts[sessionKey])
    : undefined;
  if (sessionDraft && !isComposerDraftEmpty(sessionDraft)) {
    return { ...sessionDraft, fromShared: true };
  }
  return paneDraft ?? sessionDraft;
}

export function matchesComposerDraft(
  entry: ComposerDraftEntry | undefined,
  segments: readonly RichSegment[],
  paths: readonly string[],
): boolean {
  return (
    !!entry &&
    JSON.stringify(entry.segments) === JSON.stringify(segments) &&
    JSON.stringify(entry.localFilePaths) === JSON.stringify(paths)
  );
}

export function buildPaneComposerDraftKey(sessionId: string): string {
  const normalized = sessionId.trim();
  return normalized ? `pane:${normalized}` : "";
}

function readStoreFile(storage: ComposerDraftStorage): ComposerDraftStoreFile {
  return tryReadStoreFile(storage) ?? { version: STORE_VERSION, drafts: {} };
}

function tryReadStoreFile(storage: ComposerDraftStorage): ComposerDraftStoreFile | undefined {
  try {
    const raw = storage.getItem(COMPOSER_DRAFT_STORAGE_KEY);
    if (!raw) {
      return { version: STORE_VERSION, drafts: {} };
    }
    const parsed = JSON.parse(raw) as Partial<ComposerDraftStoreFile>;
    if (parsed.version !== STORE_VERSION || typeof parsed.drafts !== "object" || !parsed.drafts) {
      return { version: STORE_VERSION, drafts: {} };
    }
    return { version: STORE_VERSION, drafts: parsed.drafts };
  } catch {
    return undefined;
  }
}

function writeStoreFile(storage: ComposerDraftStorage, file: ComposerDraftStoreFile): void {
  storage.setItem(COMPOSER_DRAFT_STORAGE_KEY, JSON.stringify(file));
}

function pruneDraftEntries(
  drafts: Record<string, ComposerDraftEntry>,
): Record<string, ComposerDraftEntry> {
  const entries = Object.entries(drafts);
  if (entries.length <= MAX_DRAFT_ENTRIES) {
    return drafts;
  }
  entries.sort((left, right) => right[1].updatedAt - left[1].updatedAt);
  return Object.fromEntries(entries.slice(0, MAX_DRAFT_ENTRIES));
}

function defaultStorage(): ComposerDraftStorage | undefined {
  if (typeof localStorage === "undefined") {
    return undefined;
  }
  return localStorage;
}

export function readComposerDraft(
  draftKey: string,
  storage: ComposerDraftStorage | undefined = defaultStorage(),
): ComposerDraftEntry | undefined {
  const normalizedKey = normalizeComposerDraftKey(draftKey);
  if (!normalizedKey || !storage) {
    return undefined;
  }
  return normalizeDraftEntry(readStoreFile(storage).drafts[normalizedKey]);
}

function normalizeDraftEntry(
  entry: ComposerDraftEntry | undefined,
): ComposerDraftEntry | undefined {
  if (!entry || typeof entry.text !== "string" || !Array.isArray(entry.localFilePaths)) {
    return undefined;
  }
  const segments = normalizeDraftSegments(entry.segments);
  const text = draftPlainText(segments) || entry.text;
  return {
    text,
    localFilePaths: normalizeLocalFilePaths(entry.localFilePaths),
    segments,
    updatedAt: typeof entry.updatedAt === "number" ? entry.updatedAt : 0,
  };
}

export function writeComposerDraft(
  draftKey: string,
  payload: Pick<ComposerDraftEntry, "localFilePaths" | "segments">,
  storage: ComposerDraftStorage | undefined = defaultStorage(),
): void {
  const normalizedKey = normalizeComposerDraftKey(draftKey);
  if (!normalizedKey || !storage) {
    return;
  }

  const file = readStoreFile(storage);
  const segments = normalizeDraftSegments(payload.segments);
  const nextEntry: ComposerDraftEntry = {
    text: draftPlainText(segments),
    localFilePaths: normalizeLocalFilePaths(payload.localFilePaths),
    segments,
    updatedAt: Date.now(),
  };

  if (isComposerDraftEmpty(nextEntry)) {
    if (normalizedKey in file.drafts) {
      delete file.drafts[normalizedKey];
      writeStoreFile(storage, file);
    }
    return;
  }

  file.drafts[normalizedKey] = nextEntry;
  file.drafts = pruneDraftEntries(file.drafts);
  writeStoreFile(storage, file);
}
