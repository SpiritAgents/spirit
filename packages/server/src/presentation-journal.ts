import type {
  RuntimePresentationEntry,
  RuntimePresentationPayload,
  RuntimePresentationState,
} from "@spiritagent/sessions";
import { boundToolOutputExcerpt } from "@spiritagent/sessions/host/tool-output-excerpt";

export const NON_UI_MAX_JOURNAL_ENTRIES = 500;
export const NON_UI_MAX_JOURNAL_BYTES = 2 * 1024 * 1024;

export interface PresentationJournalOptions {
  /** Maximum retained unacknowledged entries. Set to 0 to disable entry retention (sequence-only). */
  maxEntries?: number;
  /** Approximate maximum retained unacknowledged payload bytes. */
  maxBytes?: number;
  /** True when earlier unacknowledged entries were already evicted before reopening. */
  truncated?: boolean;
}

const TRANSIENT_EVENTS = new Set([
  "background-task-changed",
  "background-task-output",
  "tool-execution-output-chunk",
  "streaming-tool-preview",
  "update-pending-assistant-thinking",
  "context-usage-updated",
]);

/** Desktop acknowledges a cursor only after projecting its matching timeline snapshot. */
export class PresentationJournal {
  private state: RuntimePresentationState;
  private readonly maxEntries: number;
  private readonly maxBytes: number;
  private entryBytes: number[] = [];
  private totalBytes = 0;
  private isTruncated = false;

  constructor(saved?: RuntimePresentationState, options: PresentationJournalOptions = {}) {
    this.maxEntries = options.maxEntries ?? Number.POSITIVE_INFINITY;
    this.maxBytes = options.maxBytes ?? Number.POSITIVE_INFINITY;
    this.isTruncated = options.truncated === true;
    this.state = saved
      ? {
          sequence: saved.sequence,
          entries: this.maxEntries === 0 || this.isTruncated ? [] : structuredClone(saved.entries),
        }
      : { sequence: 0, entries: [] };
    for (const entry of this.state.entries) {
      const size = estimateEntryBytes(entry, this.maxBytes);
      this.entryBytes.push(size);
      this.totalBytes += size;
    }
    this.enforceRetentionBounds();
  }

  get sequence(): number {
    return this.state.sequence;
  }

  /**
   * True when bounded retention evicted unacknowledged head entries so callers know any
   * previously persisted timeline cannot be replayed incrementally and must fall back to llmHistory.
   */
  get truncated(): boolean {
    return this.isTruncated;
  }

  append(payload: RuntimePresentationPayload): number {
    const sequence = ++this.state.sequence;
    if (
      this.maxEntries === 0 ||
      this.isTruncated ||
      (payload.kind === "runtime" &&
        (TRANSIENT_EVENTS.has(payload.event.kind) ||
          (payload.event.kind === "update-pending-assistant-compaction" &&
            !payload.event.finalized)))
    ) {
      return sequence;
    }

    const entry: RuntimePresentationEntry = { ...journaledPayload(payload), sequence };
    const size = estimateEntryBytes(entry, this.maxBytes);
    this.state.entries.push(entry);
    this.entryBytes.push(size);
    this.totalBytes += size;
    this.enforceRetentionBounds();
    return sequence;
  }

  snapshot(): RuntimePresentationState {
    return structuredClone(this.state);
  }

  /**
   * Read-only persistence view for synchronous `SessionStore.savePresentation()`.
   * Entries are immutable once appended, so callers can persist without deep-cloning.
   */
  snapshotForPersistence(): RuntimePresentationState {
    return {
      sequence: this.state.sequence,
      entries: this.state.entries,
    };
  }

  acknowledge(sequence: number): void {
    if (!Number.isSafeInteger(sequence) || sequence < 0 || sequence > this.state.sequence) {
      throw new Error("Invalid presentation sequence.");
    }
    if (sequence === this.state.sequence) {
      this.isTruncated = false;
    }
    const entries = this.state.entries;
    if (entries.length === 0) {
      return;
    }
    const firstKept = findFirstEntryAfter(entries, sequence);
    if (firstKept === 0) {
      return;
    }
    if (firstKept >= entries.length) {
      this.clearEntries();
      return;
    }
    let removedBytes = 0;
    for (let i = 0; i < firstKept; i += 1) {
      removedBytes += this.entryBytes[i] ?? 0;
    }
    this.state.entries = entries.slice(firstKept);
    this.entryBytes = this.entryBytes.slice(firstKept);
    this.totalBytes = Math.max(0, this.totalBytes - removedBytes);
  }

  clear(): void {
    this.clearEntries();
    this.isTruncated = false;
  }

  private clearEntries(): void {
    this.state.entries = [];
    this.entryBytes = [];
    this.totalBytes = 0;
  }

  private enforceRetentionBounds(): void {
    const entries = this.state.entries;
    if (entries.length === 0) {
      return;
    }
    if (this.maxEntries <= 0) {
      this.clearEntries();
      return;
    }
    if (entries.length > this.maxEntries || this.totalBytes > this.maxBytes) {
      // Never retain a headless tail after dropping unacknowledged head entries: replaying a
      // partial tail onto an older Desktop timeline silently corrupts turns. Drop all partial
      // entries and mark truncated so callers fall back cleanly to llmHistory projection.
      this.isTruncated = true;
      this.clearEntries();
    }
  }
}

function findFirstEntryAfter(
  entries: readonly RuntimePresentationEntry[],
  sequence: number,
): number {
  let lo = 0;
  let hi = entries.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (entries[mid]!.sequence <= sequence) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

function estimateEntryBytes(entry: RuntimePresentationEntry, maxBytes: number): number {
  if (entry.kind === "runtime") {
    const event = entry.event;
    switch (event.kind) {
      case "background-compaction-completed":
      case "update-pending-assistant-compaction":
      case "assistant-chunk":
      case "replace-pending-assistant":
      case "assistant-thinking-segment-finalized":
        return 64 + event.text.length * 2;
      case "begin-assistant-response":
      case "assistant-response-completed":
      case "remove-pending-assistant":
      case "turn-error-retry-cleared":
        return 64;
      case "background-task-error":
        return 96 + event.error.length * 2;
      case "tool-execution-finished":
        return 256 + event.execution.output.length * 2;
      default:
        // Tool inputs can include entire files. Only serialize them for a byte budget.
        return maxBytes === Number.POSITIVE_INFINITY
          ? 0
          : Math.max(128, JSON.stringify(entry).length * 2);
    }
  }
  return 96 + entry.text.length * 2 + (entry.explicitWorkspaceFiles?.length ?? 0) * 128;
}

/**
 * The journal replays into tool cards, which show a bounded output excerpt, so it carries the
 * excerpt. Output this large is kept in full by the session's tool output archive.
 */
function journaledPayload(payload: RuntimePresentationPayload): RuntimePresentationPayload {
  if (payload.kind === "user") {
    return {
      ...payload,
      ...(payload.explicitWorkspaceFiles
        ? {
            explicitWorkspaceFiles:
              payload.explicitWorkspaceFiles.length > 0
                ? structuredClone(payload.explicitWorkspaceFiles)
                : [],
          }
        : {}),
    };
  }
  const { event } = payload;
  switch (event.kind) {
    case "begin-assistant-response":
      return { kind: "runtime", event: { ...event } };
    case "assistant-response-completed":
    case "remove-pending-assistant":
    case "turn-error-retry-cleared":
      return { kind: "runtime", event: { kind: event.kind } };
    case "assistant-chunk":
    case "replace-pending-assistant":
    case "assistant-thinking-segment-finalized":
    case "background-task-error":
    case "turn-error-retry":
      return { kind: "runtime", event: { ...event } };
    case "tool-execution-finished": {
      const { execution } = event;
      return {
        kind: "runtime",
        event: {
          ...event,
          execution: {
            ...structuredClone({ ...execution, output: "" }),
            output: boundToolOutputExcerpt(execution.output),
          },
        },
      };
    }
    default:
      return structuredClone(payload);
  }
}
