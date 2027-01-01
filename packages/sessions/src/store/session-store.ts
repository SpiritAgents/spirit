import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm, unlink } from "node:fs/promises";
import path from "node:path";

import type {
  BackgroundTaskRecord,
  ChatArchive,
  SubagentSessionArchiveEntry,
} from "@spiritagent/agent-core";
import type { WorkLocationKind } from "@spiritagent/api/work-location";
import type { ModelRef } from "@spiritagent/config";
import type {
  EffectiveModelKnobs,
  ModelKnobSelection,
  ProviderTurnPurpose,
  ProviderUsage,
} from "@spiritagent/provider";
import type { HostRecordedFileChange } from "@spiritagent/workspace";

import type {
  RuntimePresentationEntry,
  RuntimePresentationState,
} from "../runtime-presentation.js";
import type {
  SessionRequestSource,
  StoredSessionKind,
  StoredSessionOrigin,
  StoredSessionTitleSource,
} from "@spiritagent/api/stored-sessions";
import type { HostTodoRecord } from "@spiritagent/api/tools";

import { releaseHistoryMedia, saveHistoryMedia } from "./history-media.js";
export { readHistoryMedia } from "./history-media.js";
import { SessionDatabase, type SqlRow, type SqlValue } from "./database.js";
import {
  captureIdentitySnapshot,
  matchesIdentitySnapshot,
  type IdentitySnapshotNode,
} from "../identity-snapshot.js";
import { assertSessionId } from "../session-id.js";
import { nestedThreadCallId } from "../subagent-viewer.js";
import { sessionBlobsDir, sessionFilesDir, sessionsDatabasePath } from "./paths.js";

export type { StoredSessionKind, StoredSessionOrigin } from "@spiritagent/api/stored-sessions";

export type StoredSessionApprovalLevel = "default" | "bypass-approval";

/** One Spirit request or one provider-managed turn, independent of replayable history. */
export interface SessionUsage {
  startedAtUnixMs: number;
  harness: "spirit" | "provider";
  providerId: string;
  instanceId: string;
  model: string;
  purpose: ProviderTurnPurpose;
  knobs: EffectiveModelKnobs;
  usage: ProviderUsage;
}

export type ProcessGroupTitle = NonNullable<
  import("@spiritagent/api/types").ConversationSnapshot["processGroupTitles"]
>[number];

export interface StoredComposerPrediction {
  sourceTurnId: string;
  endedAt: number;
  /** Absent while pending, null for an explicit model abstention. */
  suggestion?: string | null;
}

/** Only explicit thread overrides are stored. Other settings follow the model preferences. */
export interface StoredSessionModel extends ModelRef {
  /** Daemon-only identity of the connection authorized to receive this session's history. */
  instanceHash?: string;
  options?: ModelKnobSelection;
  generationOptions?: import("@spiritagent/provider").JsonObject;
  /** A thread tool selected this model. Passive clients must adopt the daemon selection. */
  selectedByThread?: true;
}

export interface StoredRequestSource extends SessionRequestSource {
  knobs: EffectiveModelKnobs;
  instanceHash: string;
}

export interface StoredSession {
  id: string;
  kind: StoredSessionKind;
  workspaceRoot: string;
  title?: string;
  titleSource?: StoredSessionTitleSource;
  gitBranch?: string;
  workLocation?: WorkLocationKind;
  worktreePath?: string;
  worktreeBranch?: string;
  modelRef?: StoredSessionModel;
  requestSource?: StoredRequestSource;
  approvalLevel?: StoredSessionApprovalLevel;
  pinnedAtUnixMs?: number;
  createdAtUnixMs: number;
  /** Last user activity; the session list sorts by it. */
  updatedAtUnixMs: number;
  origin?: StoredSessionOrigin;
  /** True once the session holds history; uninitialized sessions are unlisted drafts. */
  initialized: boolean;
  /** Small client-owned state the daemon stores without interpreting it. */
  clientState?: Record<string, unknown>;
}

export type StoredSessionSummary = Pick<
  StoredSession,
  | "id"
  | "kind"
  | "workspaceRoot"
  | "title"
  | "gitBranch"
  | "pinnedAtUnixMs"
  | "updatedAtUnixMs"
  | "requestSource"
  | "origin"
>;

interface SessionListFilter {
  kinds?: readonly StoredSessionKind[];
  workspaceRoot?: string;
}

export interface CreateStoredSessionInput {
  id: string;
  kind?: StoredSessionKind;
  workspaceRoot: string;
  title?: string;
  titleSource?: StoredSessionTitleSource;
  gitBranch?: string;
  workLocation?: WorkLocationKind;
  worktreePath?: string;
  worktreeBranch?: string;
  modelRef?: StoredSessionModel;
  approvalLevel?: StoredSessionApprovalLevel;
  pinnedAtUnixMs?: number;
  createdAtUnixMs?: number;
  updatedAtUnixMs?: number;
  origin?: StoredSessionOrigin;
  clientState?: Record<string, unknown>;
}

/** `undefined` leaves a field unchanged; `null` clears an optional field. */
export interface StoredSessionPatch {
  kind?: StoredSessionKind;
  workspaceRoot?: string;
  title?: string | null;
  titleSource?: StoredSessionTitleSource | null;
  gitBranch?: string | null;
  workLocation?: WorkLocationKind | null;
  worktreePath?: string | null;
  worktreeBranch?: string | null;
  modelRef?: StoredSessionModel | null;
  approvalLevel?: StoredSessionApprovalLevel | null;
  pinnedAtUnixMs?: number | null;
  updatedAtUnixMs?: number;
  origin?: StoredSessionOrigin | null;
  initialized?: boolean;
  clientState?: Record<string, unknown> | null;
}

export interface StoredTimeline {
  revision: number;
  updatedAtUnixMs: number;
  /** Presentation sequence the timeline already reflects. */
  presentationSequence: number;
  turns: unknown[];
}

export interface TimelineUpdate {
  /** Empty for the session's own timeline, otherwise a subagent session ID. */
  scope?: string;
  /** Number of turns after the update; stored turns at or beyond it are removed. */
  turnCount: number;
  /** New or changed turns by position. */
  turns: ReadonlyArray<{ position: number; turn: unknown }>;
  presentationSequence?: number;
}

export interface RewindCheckpointMetadata {
  id: string;
  messageId: number;
  messageIndex: number;
  sequence: number;
  createdAtUnixMs: number;
}

interface RewindSubagentState {
  subagentSessionId: string;
  position: number;
  state: string;
  historyHead: number | null;
}

interface RewindCheckpointState {
  subagents: RewindSubagentState[];
  todos: HostTodoRecord[];
  runtimeState: string | null;
}

/** Session state as it was before a user turn; becomes a checkpoint once a message claims it. */
export interface RewindPoint {
  sequence: number;
  historyHead: number | null;
  state: RewindCheckpointState;
}

export interface StoredFileChange extends HostRecordedFileChange {
  id: string;
  sequence: number;
}

export interface RewindRestoreResult {
  archive: ChatArchive;
  timeline: StoredTimeline;
  todos: HostTodoRecord[];
  checkpoints: RewindCheckpointMetadata[];
}

export interface SessionLeaseOwner {
  id: string;
  pid: number;
}

export interface SessionLease {
  release(): void;
}

export interface StoredSessionExport {
  session: Omit<StoredSession, "requestSource" | "modelRef"> & {
    modelRef?: Omit<StoredSessionModel, "instanceHash">;
  };
  archive: ChatArchive;
  presentation: RuntimePresentationState;
  timeline?: StoredTimeline;
  subagentTimelines: Record<string, unknown[]>;
  todos: HostTodoRecord[];
  rewind: { checkpoints: RewindCheckpointMetadata[]; fileChanges: StoredFileChange[] };
  backgroundTasks: BackgroundTaskRecord[];
}

type HistoryEntry = ChatArchive["llmHistory"][number];

/** Contents larger than this live in a blob file instead of a database row. */
const INLINE_FILE_CONTENT_MAX_BYTES = 256 * 1024;
const MAIN_TIMELINE_SCOPE = "";
/**
 * High enough to cache large structured tool outputs (>4096 nodes) while still
 * bounding snapshot memory on pathological graphs.
 */
const MAX_HASH_SNAPSHOT_NODES = 65_536;
const MAX_CACHED_HISTORY_CHAINS = 128;
const MAX_CONCURRENT_BLOB_READS = 16;

const SESSION_LIST_COLUMNS = `id, kind, workspace_root, title, git_branch, pinned_at,
  created_at, updated_at, origin, model_ref, client_state,
  json_extract(runtime_state, '$.requestSource') AS request_source`;
const SESSION_COLUMNS = `${SESSION_LIST_COLUMNS}, title_source, work_location,
  worktree_path, worktree_branch, approval_level, initialized`;

type ForkPointKey = string | { compaction: string };

function forkPointHash(key: ForkPointKey): string {
  return typeof key === "string"
    ? hashText(key.trim())
    : `compaction:${hashText(key.compaction.trim())}`;
}

function hashText(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("base64url").slice(0, 22);
}

interface CachedJsonHash {
  hash: string;
  snapshot: IdentitySnapshotNode;
}

const historyEntryHashCache = new WeakMap<object, CachedJsonHash>();
const timelineTurnHashCache = new WeakMap<object, CachedJsonHash>();

function resolveCachedJsonHash(
  value: unknown,
  cache: WeakMap<object, CachedJsonHash>,
): { hash: string; payload?: string } {
  if (typeof value === "object" && value !== null) {
    const cached = cache.get(value);
    if (cached && matchesIdentitySnapshot(value, cached.snapshot)) {
      return { hash: cached.hash };
    }
    const payload = JSON.stringify(value);
    const hash = hashText(payload);
    const snapshot = captureIdentitySnapshot(value, { remaining: MAX_HASH_SNAPSHOT_NODES });
    if (snapshot) {
      cache.set(value, { hash, snapshot });
    } else {
      cache.delete(value);
    }
    return { hash, payload };
  }
  const payload = JSON.stringify(value);
  return { hash: hashText(payload), payload };
}

function parseJson<T>(value: SqlValue | undefined): T | undefined {
  return typeof value === "string" ? (JSON.parse(value) as T) : undefined;
}

// A client archive can neither export provider configuration fingerprints nor
// assert that an arbitrary conversation was previously sent to a given model.
function archiveRuntimeState(value: SqlValue | undefined) {
  const state = parseJson<ChatArchive>(value);
  return {
    ...(state?.backgroundTaskNotifications
      ? { backgroundTaskNotifications: state.backgroundTaskNotifications }
      : {}),
    ...(state?.nestedAgentsSeen ? { nestedAgentsSeen: state.nestedAgentsSeen } : {}),
  };
}

function optionalText(value: SqlValue | undefined): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function optionalNumber(value: SqlValue | undefined): number | undefined {
  return typeof value === "number" ? value : undefined;
}

function jsonOrNull(value: unknown): string | null {
  return value === undefined || value === null ? null : JSON.stringify(value);
}

function assertPresentationState(state: RuntimePresentationState): void {
  let previous = 0;
  const valid =
    Number.isSafeInteger(state.sequence) &&
    state.sequence >= 0 &&
    state.entries.every((entry) => {
      const ordered =
        Number.isSafeInteger(entry.sequence) &&
        entry.sequence > previous &&
        entry.sequence <= state.sequence;
      previous = entry.sequence;
      return ordered;
    });
  if (!valid) {
    throw new Error("Invalid presentation journal: sequences must increase up to the cursor.");
  }
}

function sessionFromRow(row: SqlRow): StoredSession {
  const title = optionalText(row.title);
  const titleSource = optionalText(row.title_source) as StoredSessionTitleSource | undefined;
  const gitBranch = optionalText(row.git_branch);
  const workLocation = optionalText(row.work_location) as WorkLocationKind | undefined;
  const worktreePath = optionalText(row.worktree_path);
  const worktreeBranch = optionalText(row.worktree_branch);
  const modelRef = parseJson<StoredSessionModel>(row.model_ref);
  const requestSource = parseJson<StoredRequestSource>(row.request_source);
  const approvalLevel = optionalText(row.approval_level) as StoredSessionApprovalLevel | undefined;
  const pinnedAtUnixMs = optionalNumber(row.pinned_at);
  const origin = parseJson<StoredSessionOrigin>(row.origin);
  const clientState = parseJson<Record<string, unknown>>(row.client_state);
  return {
    id: String(row.id),
    kind: String(row.kind) as StoredSessionKind,
    workspaceRoot: String(row.workspace_root),
    ...(title ? { title } : {}),
    ...(titleSource ? { titleSource } : {}),
    ...(gitBranch ? { gitBranch } : {}),
    ...(workLocation ? { workLocation } : {}),
    ...(worktreePath ? { worktreePath } : {}),
    ...(worktreeBranch ? { worktreeBranch } : {}),
    ...(modelRef ? { modelRef } : {}),
    ...(requestSource ? { requestSource } : {}),
    ...(approvalLevel ? { approvalLevel } : {}),
    ...(pinnedAtUnixMs !== undefined ? { pinnedAtUnixMs } : {}),
    createdAtUnixMs: Number(row.created_at),
    updatedAtUnixMs: Number(row.updated_at),
    ...(origin ? { origin } : {}),
    initialized: row.initialized === 1,
    ...(clientState ? { clientState } : {}),
  };
}

function sessionListing(filter: SessionListFilter) {
  const kinds = filter.kinds ?? ["default", "automation"];
  if (!kinds.length) return;
  const conditions = ["initialized = 1", `kind IN (${kinds.map(() => "?").join(", ")})`];
  const params: SqlValue[] = [...kinds];
  if (filter.workspaceRoot !== undefined) {
    conditions.push("workspace_root = ?");
    params.push(filter.workspaceRoot);
  }
  return {
    sql: `FROM sessions WHERE ${conditions.join(" AND ")} ORDER BY updated_at DESC, id`,
    params,
  };
}

function sessionSummaryFromRow(row: SqlRow): StoredSessionSummary {
  // Report corrupt metadata in the same order as a full read, even beyond a client limit.
  parseJson(row.model_ref);
  const requestSource = parseJson<StoredRequestSource>(row.request_source);
  const origin = parseJson<StoredSessionOrigin>(row.origin);
  parseJson(row.client_state);
  return {
    id: String(row.id),
    kind: String(row.kind) as StoredSessionKind,
    workspaceRoot: String(row.workspace_root),
    title: optionalText(row.title),
    gitBranch: optionalText(row.git_branch),
    pinnedAtUnixMs: optionalNumber(row.pinned_at),
    updatedAtUnixMs: Number(row.updated_at),
    requestSource,
    origin,
  };
}

function checkpointFromRow(row: SqlRow): RewindCheckpointMetadata {
  return {
    id: String(row.id),
    messageId: Number(row.message_id),
    messageIndex: Number(row.message_index),
    sequence: Number(row.sequence),
    createdAtUnixMs: Number(row.created_at),
  };
}

/**
 * The session database of one data directory. It is the only durable copy of a session's
 * history, timeline, rewind points, todos, and task records; only the daemon and the ACP
 * server open it.
 */
export class SessionStore {
  private readonly database: SessionDatabase;
  private readonly historyChainCache = new Map<number, Array<{ id: number; hash: string }>>();
  private lastDataVersion: number | undefined;
  private backgroundTaskVersion = 0;
  private readonly beforeDeleteHooks = new Map<string, Set<() => Promise<void>>>();

  constructor(readonly spiritDataDir: string) {
    this.database = new SessionDatabase(sessionsDatabasePath(spiritDataDir));
  }

  close(): void {
    const pendingHooks: Array<() => Promise<void>> = [];
    for (const hooks of this.beforeDeleteHooks.values()) {
      for (const hook of hooks) {
        pendingHooks.push(hook);
      }
    }
    this.beforeDeleteHooks.clear();
    for (const hook of pendingHooks) {
      void hook().catch(() => {});
    }
    this.historyChainCache.clear();
    this.lastDataVersion = undefined;
    this.backgroundTaskVersion += 1;
    this.database.close();
  }

  /** Monotonic in-process counter bumped on background task inserts, updates, deletes, and rollbacks. */
  getBackgroundTaskVersion(): number {
    return this.backgroundTaskVersion;
  }

  /** SQLite `PRAGMA data_version` for detecting mutations committed by other connections. */
  getDataVersion(): number {
    return Number(this.database.get("PRAGMA data_version")?.data_version ?? 0);
  }

  /**
   * Registers an async cleanup callback invoked before a session's files are removed.
   * Callers should register only while holding open resources (e.g. pooled log FDs) and
   * invoke the returned disposer as soon as those resources are released.
   */
  registerBeforeDeleteHook(sessionId: string, hook: () => Promise<void>): () => void {
    let hooks = this.beforeDeleteHooks.get(sessionId);
    if (!hooks) {
      hooks = new Set();
      this.beforeDeleteHooks.set(sessionId, hooks);
    }
    hooks.add(hook);
    return () => {
      const current = this.beforeDeleteHooks.get(sessionId);
      if (!current) {
        return;
      }
      current.delete(hook);
      if (current.size === 0) {
        this.beforeDeleteHooks.delete(sessionId);
      }
    };
  }

  private syncHistoryChainCache(): void {
    const version = Number(this.database.get("PRAGMA data_version")?.data_version ?? 0);
    if (this.lastDataVersion !== version) {
      this.historyChainCache.clear();
      this.lastDataVersion = version;
    }
  }

  private cacheHistoryChain(head: number, chain: Array<{ id: number; hash: string }>): void {
    if (this.historyChainCache.has(head)) {
      this.historyChainCache.delete(head);
    } else if (this.historyChainCache.size >= MAX_CACHED_HISTORY_CHAINS) {
      const oldest = this.historyChainCache.keys().next().value;
      if (oldest !== undefined) {
        this.historyChainCache.delete(oldest);
      }
    }
    this.historyChainCache.set(head, chain);
  }

  transaction<T>(work: () => T): T {
    try {
      return this.database.transaction(work);
    } catch (error) {
      // Clear in-memory caches on outer or inner rollback so rolled-back rowids/state are never reused.
      this.historyChainCache.clear();
      this.backgroundTaskVersion += 1;
      throw error;
    }
  }

  // Sessions

  createSession(input: CreateStoredSessionInput): StoredSession {
    const now = Date.now();
    const createdAt = input.createdAtUnixMs ?? now;
    this.database.run(
      `INSERT INTO sessions (id, kind, workspace_root, title, title_source,
         git_branch, work_location, worktree_path, worktree_branch, model_ref,
         approval_level, pinned_at, created_at, updated_at, origin, client_state)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      assertSessionId(input.id),
      input.kind ?? "default",
      input.workspaceRoot,
      input.title ?? null,
      input.titleSource ?? null,
      input.gitBranch ?? null,
      input.workLocation ?? null,
      input.worktreePath ?? null,
      input.worktreeBranch ?? null,
      jsonOrNull(input.modelRef),
      input.approvalLevel ?? null,
      input.pinnedAtUnixMs ?? null,
      createdAt,
      input.updatedAtUnixMs ?? createdAt,
      jsonOrNull(input.origin),
      jsonOrNull(input.clientState),
    );
    return this.requireSession(input.id);
  }

  getSession(sessionId: string): StoredSession | undefined {
    const row = this.database.get(
      `SELECT ${SESSION_COLUMNS} FROM sessions WHERE id = ?`,
      sessionId,
    );
    return row ? sessionFromRow(row) : undefined;
  }

  requireSession(sessionId: string): StoredSession {
    const session = this.getSession(sessionId);
    if (!session) {
      throw new Error(`Unknown session: ${sessionId}`);
    }
    return session;
  }

  updateSession(sessionId: string, patch: StoredSessionPatch): StoredSession {
    const assignments: string[] = [];
    const params: SqlValue[] = [];
    const set = (column: string, value: SqlValue | undefined): void => {
      if (value === undefined) return;
      assignments.push(`${column} = ?`);
      params.push(value);
    };
    set("kind", patch.kind);
    set("workspace_root", patch.workspaceRoot);
    set("title", patch.title);
    set("title_source", patch.titleSource);
    set("git_branch", patch.gitBranch);
    set("work_location", patch.workLocation);
    set("worktree_path", patch.worktreePath);
    set("worktree_branch", patch.worktreeBranch);
    set("model_ref", patch.modelRef === undefined ? undefined : jsonOrNull(patch.modelRef));
    set("approval_level", patch.approvalLevel);
    set("pinned_at", patch.pinnedAtUnixMs);
    set("updated_at", patch.updatedAtUnixMs);
    set("origin", patch.origin === undefined ? undefined : jsonOrNull(patch.origin));
    set("initialized", patch.initialized === undefined ? undefined : Number(patch.initialized));
    set(
      "client_state",
      patch.clientState === undefined ? undefined : jsonOrNull(patch.clientState),
    );
    if (assignments.length > 0) {
      const result = this.database.run(
        `UPDATE sessions SET ${assignments.join(", ")} WHERE id = ?`,
        ...params,
        sessionId,
      );
      if (result.changes === 0) {
        throw new Error(`Unknown session: ${sessionId}`);
      }
    }
    return this.requireSession(sessionId);
  }

  /** Read the fields used by the session list without constructing full session objects. */
  listSessionSummaries(filter: SessionListFilter = {}): StoredSessionSummary[] {
    const listing = sessionListing(filter);
    if (!listing) return [];
    return this.database
      .all(`SELECT ${SESSION_LIST_COLUMNS} ${listing.sql}`, ...listing.params)
      .map(sessionSummaryFromRow);
  }

  /**
   * Initialized sessions, most recently active first. Reads session rows only: no history or
   * timeline payload is touched.
   */
  listSessions(filter: SessionListFilter = {}): StoredSession[] {
    const listing = sessionListing(filter);
    if (!listing) return [];
    return this.database
      .all(`SELECT ${SESSION_COLUMNS} ${listing.sql}`, ...listing.params)
      .map(sessionFromRow);
  }

  /**
   * User-facing sessions created before `createdBeforeUnixMs` that never received a turn: drafts
   * whose client went away without discarding them.
   */
  listAbandonedDrafts(createdBeforeUnixMs: number): string[] {
    return this.database
      .all(
        "SELECT id FROM sessions WHERE initialized = 0 AND kind = 'default' AND created_at < ?",
        createdBeforeUnixMs,
      )
      .map((row) => String(row.id));
  }

  saveHistoryMedia(sessionId: string, bytes: Uint8Array, extension: string): Promise<string> {
    return saveHistoryMedia(this.database, this.spiritDataDir, sessionId, bytes, extension);
  }

  /** Removes the session's rows and its files. Resolves to false for an unknown session. */
  async deleteSession(sessionId: string): Promise<boolean> {
    assertSessionId(sessionId);
    const hooks = this.beforeDeleteHooks.get(sessionId);
    if (hooks && hooks.size > 0) {
      await Promise.all([...hooks].map((hook) => hook().catch(() => {})));
    }
    const { deleted, files } = this.database.transaction(() => {
      const files = this.database
        .all("SELECT path FROM session_media WHERE session_id = ?", sessionId)
        .map((row) => String(row.path));
      this.database.run("DELETE FROM session_leases WHERE session_id = ?", sessionId);
      const deleted = this.database.run("DELETE FROM sessions WHERE id = ?", sessionId).changes > 0;
      return { deleted, files };
    });
    releaseHistoryMedia(this.database, this.spiritDataDir, files);
    this.historyChainCache.clear();
    this.backgroundTaskVersion += 1;
    await Promise.all([
      rm(sessionFilesDir(this.spiritDataDir, sessionId), { recursive: true, force: true }),
      rm(sessionBlobsDir(this.spiritDataDir, sessionId), { recursive: true, force: true }),
    ]);
    return deleted;
  }

  /** Preserve the provider's counts. Cache and reasoning details can overlap the totals. */
  recordUsage(sessionId: string, entry: SessionUsage): void {
    const { usage, knobs } = entry;
    this.database.run(
      `INSERT INTO session_usage (
        session_id, started_at, harness, provider_id, instance_id, model, purpose, effort, service_tier,
        input_tokens, output_tokens, reasoning_tokens, cache_read_tokens, cache_write_tokens
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      sessionId,
      entry.startedAtUnixMs,
      entry.harness,
      entry.providerId,
      entry.instanceId,
      entry.model,
      entry.purpose,
      knobs.effort ?? null,
      knobs.serviceTier ?? null,
      usage.inputTokens,
      usage.outputTokens,
      usage.reasoningTokens ?? null,
      usage.cacheReadTokens ?? null,
      usage.cacheWriteTokens ?? null,
    );
  }

  // History

  /** Entry IDs and hashes of the chain ending at `head`, oldest first. */
  private historyChain(head: number | null): Array<{ id: number; hash: string }> {
    this.syncHistoryChainCache();
    if (head === null) {
      return [];
    }
    const cached = this.historyChainCache.get(head);
    if (cached) {
      this.historyChainCache.delete(head);
      this.historyChainCache.set(head, cached);
      return cached;
    }
    const chain = this.database
      .all(
        `WITH RECURSIVE chain (id, parent_id, hash, depth) AS (
           SELECT id, parent_id, hash, 0 FROM history_entries WHERE id = ?
           UNION ALL
           SELECT entry.id, entry.parent_id, entry.hash, chain.depth + 1
           FROM history_entries AS entry JOIN chain ON entry.id = chain.parent_id
         )
         SELECT id, hash FROM chain ORDER BY depth DESC`,
        head,
      )
      .map((row) => ({ id: Number(row.id), hash: String(row.hash) }));
    this.cacheHistoryChain(head, chain);
    return chain;
  }

  private readHistory(head: number | null): HistoryEntry[] {
    if (head === null) {
      return [];
    }
    return this.database
      .all(
        `WITH RECURSIVE chain (id, parent_id, payload, depth) AS (
           SELECT id, parent_id, payload, 0 FROM history_entries WHERE id = ?
           UNION ALL
           SELECT entry.id, entry.parent_id, entry.payload, chain.depth + 1
           FROM history_entries AS entry JOIN chain ON entry.id = chain.parent_id
         )
         SELECT payload FROM chain ORDER BY depth DESC`,
        head,
      )
      .map((row) => JSON.parse(String(row.payload)) as HistoryEntry);
  }

  /**
   * Makes the chain ending at `head` equal `entries` by inserting only what differs. Entries
   * are never rewritten: a history that diverges from the stored chain branches off at the
   * last shared entry, so chains still referenced by rewind checkpoints stay intact.
   */
  private writeHistory(
    sessionId: string,
    head: number | null,
    entries: readonly HistoryEntry[],
  ): { head: number | null; diverged: boolean } {
    const chain = this.historyChain(head);
    const computedPayloads = new Map<number, string>();
    const hashes = new Map<number, string>();

    let shared = 0;
    while (shared < chain.length && shared < entries.length) {
      const resolved = resolveCachedJsonHash(entries[shared]!, historyEntryHashCache);
      hashes.set(shared, resolved.hash);
      if (resolved.payload !== undefined) {
        computedPayloads.set(shared, resolved.payload);
      }
      if (chain[shared]!.hash !== resolved.hash) {
        break;
      }
      shared += 1;
    }

    let nextHead = shared > 0 ? chain[shared - 1]!.id : null;
    if (shared === chain.length && shared === entries.length) {
      return { head: nextHead, diverged: false };
    }
    const nextChain = shared > 0 ? chain.slice(0, shared) : [];
    for (let index = shared; index < entries.length; index += 1) {
      const entry = entries[index]!;
      let hash = hashes.get(index);
      let payload = computedPayloads.get(index);
      if (hash === undefined) {
        const resolved = resolveCachedJsonHash(entry, historyEntryHashCache);
        hash = resolved.hash;
        payload = resolved.payload;
      }
      payload ??= JSON.stringify(entry);
      nextHead = this.database.run(
        "INSERT INTO history_entries (session_id, parent_id, hash, payload) VALUES (?, ?, ?, ?)",
        sessionId,
        nextHead,
        hash,
        payload,
      ).lastInsertRowid;
      nextChain.push({ id: nextHead, hash });
    }
    if (nextHead !== null) {
      this.cacheHistoryChain(nextHead, nextChain);
    }
    return { head: nextHead, diverged: shared < chain.length };
  }

  /** Deletes history entries no head reaches: the session's, a subagent's, or a checkpoint's. */
  private collectUnreachableHistory(sessionId: string): void {
    this.historyChainCache.clear();
    this.database.run(
      `WITH RECURSIVE live (id) AS (
         SELECT history_head FROM sessions WHERE id = ?1
         UNION
         SELECT history_head FROM subagent_sessions WHERE session_id = ?1
         UNION
         SELECT history_head FROM rewind_checkpoints WHERE session_id = ?1
         UNION
         SELECT json_extract(subagent.value, '$.historyHead')
         FROM rewind_checkpoints AS checkpoint,
              json_each(checkpoint.state, '$.subagents') AS subagent
         WHERE checkpoint.session_id = ?1
         UNION
         SELECT history_head FROM session_fork_points WHERE session_id = ?1
         UNION
         SELECT json_extract(subagent.value, '$.historyHead')
         FROM session_fork_points AS point, json_each(point.state, '$.subagents') AS subagent
         WHERE point.session_id = ?1
         UNION
         SELECT entry.parent_id FROM history_entries AS entry JOIN live ON entry.id = live.id
       )
       DELETE FROM history_entries
       WHERE session_id = ?1 AND id NOT IN (SELECT id FROM live WHERE id IS NOT NULL)`,
      sessionId,
    );
  }

  private sessionRow(sessionId: string, columns: string): SqlRow {
    const row = this.database.get(`SELECT ${columns} FROM sessions WHERE id = ?`, sessionId);
    if (!row) {
      throw new Error(`Unknown session: ${sessionId}`);
    }
    return row;
  }

  readArchive(sessionId: string): ChatArchive {
    const row = this.sessionRow(sessionId, "history_head, approval_level, runtime_state");
    const runtimeState = archiveRuntimeState(row.runtime_state);
    const approvalLevel = optionalText(row.approval_level) as
      | StoredSessionApprovalLevel
      | undefined;
    const subagentSessions = this.database
      .all(
        `SELECT state, history_head FROM subagent_sessions WHERE session_id = ? ORDER BY position`,
        sessionId,
      )
      .map((subagent): SubagentSessionArchiveEntry => ({
        ...(JSON.parse(String(subagent.state)) as Omit<SubagentSessionArchiveEntry, "llmHistory">),
        llmHistory: this.readHistory(optionalNumber(subagent.history_head) ?? null),
      }));
    return {
      messages: [],
      assistantAux: [],
      ...runtimeState,
      llmHistory: this.readHistory(optionalNumber(row.history_head) ?? null),
      subagentSessions,
      ...(approvalLevel ? { approvalLevel } : {}),
    };
  }

  /** Persists a runtime archive, writing only history entries the session does not hold yet. */
  saveArchive(sessionId: string, archive: ChatArchive, requestSource?: StoredRequestSource): void {
    try {
      this.database.transaction(() => {
        const row = this.sessionRow(sessionId, "history_head");
        const main = this.writeHistory(
          sessionId,
          optionalNumber(row.history_head) ?? null,
          archive.llmHistory,
        );
        let diverged = main.diverged;

        const storedSubagents = new Map(
          this.database
            .all(
              "SELECT subagent_session_id, history_head FROM subagent_sessions WHERE session_id = ?",
              sessionId,
            )
            .map((subagent) => [
              String(subagent.subagent_session_id),
              optionalNumber(subagent.history_head) ?? null,
            ]),
        );
        const subagents = archive.subagentSessions ?? [];
        subagents.forEach((subagent, position) => {
          const { llmHistory, ...state } = subagent;
          const subagentSessionId = subagent.summary.sessionId;
          const written = this.writeHistory(
            sessionId,
            storedSubagents.get(subagentSessionId) ?? null,
            llmHistory,
          );
          diverged ||= written.diverged;
          storedSubagents.delete(subagentSessionId);
          this.database.run(
            `INSERT INTO subagent_sessions (session_id, subagent_session_id, position, state, history_head)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT (session_id, subagent_session_id) DO UPDATE
             SET position = excluded.position, state = excluded.state,
                 history_head = excluded.history_head`,
            sessionId,
            subagentSessionId,
            position,
            JSON.stringify(state),
            written.head,
          );
        });
        for (const removed of storedSubagents.keys()) {
          diverged = true;
          this.database.run(
            "DELETE FROM subagent_sessions WHERE session_id = ? AND subagent_session_id = ?",
            sessionId,
            removed,
          );
        }

        const runtimeState = {
          ...(requestSource ? { requestSource } : {}),
          ...(archive.backgroundTaskNotifications?.length
            ? { backgroundTaskNotifications: archive.backgroundTaskNotifications }
            : {}),
          ...(archive.nestedAgentsSeen && Object.keys(archive.nestedAgentsSeen).length > 0
            ? { nestedAgentsSeen: archive.nestedAgentsSeen }
            : {}),
        };
        this.database.run(
          "UPDATE sessions SET history_head = ?, runtime_state = ? WHERE id = ?",
          main.head,
          Object.keys(runtimeState).length > 0 ? JSON.stringify(runtimeState) : null,
          sessionId,
        );
        if (diverged) {
          this.collectUnreachableHistory(sessionId);
        }
      });
    } catch (error) {
      // Never retain history head entries inserted during a rolled-back transaction.
      this.historyChainCache.clear();
      throw error;
    }
  }

  // Presentation journal

  readPresentation(sessionId: string): RuntimePresentationState {
    const row = this.sessionRow(sessionId, "presentation_sequence");
    return {
      sequence: Number(row.presentation_sequence),
      entries: this.database
        .all(
          "SELECT payload FROM presentation_events WHERE session_id = ? ORDER BY sequence",
          sessionId,
        )
        .map((event) => JSON.parse(String(event.payload)) as RuntimePresentationEntry),
    };
  }

  /** Persists the journal: drops acknowledged entries and appends the ones recorded since. */
  savePresentation(sessionId: string, state: RuntimePresentationState): void {
    assertPresentationState(state);
    this.database.transaction(() => {
      const first = state.entries[0]?.sequence;
      const last = state.entries.at(-1)?.sequence;
      if (first === undefined || last === undefined) {
        this.database.run("DELETE FROM presentation_events WHERE session_id = ?", sessionId);
      } else {
        this.database.run(
          "DELETE FROM presentation_events WHERE session_id = ? AND (sequence < ? OR sequence > ?)",
          sessionId,
          first,
          last,
        );
        const stored = this.database.get(
          "SELECT MAX(sequence) AS sequence FROM presentation_events WHERE session_id = ?",
          sessionId,
        );
        const storedLast = optionalNumber(stored?.sequence) ?? -1;
        for (const entry of state.entries) {
          if (entry.sequence > storedLast) {
            this.database.run(
              "INSERT INTO presentation_events (session_id, sequence, payload) VALUES (?, ?, ?)",
              sessionId,
              entry.sequence,
              JSON.stringify(entry),
            );
          }
        }
      }
      const result = this.database.run(
        "UPDATE sessions SET presentation_sequence = ? WHERE id = ?",
        state.sequence,
        sessionId,
      );
      if (result.changes === 0) {
        throw new Error(`Unknown session: ${sessionId}`);
      }
    });
  }

  // Timeline

  readTimeline(sessionId: string): StoredTimeline | undefined {
    const state = this.readTimelineState(sessionId);
    return state
      ? { ...state, turns: this.readTimelineTurns(sessionId, MAIN_TIMELINE_SCOPE) }
      : undefined;
  }

  /** Clearing a timeline removes its snapshot but still advances the session's revision. */
  readTimelineRevision(sessionId: string): number {
    return Number(this.sessionRow(sessionId, "timeline_revision").timeline_revision);
  }

  /** Revision and presentation cursor of the session timeline, without its turns. */
  readTimelineState(sessionId: string): Omit<StoredTimeline, "turns"> | undefined {
    const row = this.sessionRow(
      sessionId,
      "timeline_revision, timeline_presentation_sequence, timeline_updated_at",
    );
    const updatedAtUnixMs = optionalNumber(row.timeline_updated_at);
    if (updatedAtUnixMs === undefined) {
      return undefined;
    }
    return {
      revision: Number(row.timeline_revision),
      updatedAtUnixMs,
      presentationSequence: Number(row.timeline_presentation_sequence),
    };
  }

  /** Only the stable turn preceding a changed suffix and the suffix itself are needed. */
  readTimelineSuffix(sessionId: string, start: number): unknown[] {
    return this.readTimelineTurns(sessionId, MAIN_TIMELINE_SCOPE, start);
  }

  private readTimelineTurns(sessionId: string, scope: string, start = 0): unknown[] {
    return this.database
      .all(
        "SELECT payload FROM timeline_turns WHERE session_id = ? AND scope = ? AND position >= ? ORDER BY position",
        sessionId,
        scope,
        start,
      )
      .map((turn) => JSON.parse(String(turn.payload)) as unknown);
  }

  /** Subagent timelines by subagent session ID. */
  readSubagentTimelines(sessionId: string): Record<string, unknown[]> {
    const timelines: Record<string, unknown[]> = {};
    for (const turn of this.database.all(
      "SELECT scope, payload FROM timeline_turns WHERE session_id = ? AND scope <> '' ORDER BY scope, position",
      sessionId,
    )) {
      (timelines[String(turn.scope)] ??= []).push(JSON.parse(String(turn.payload)) as unknown);
    }
    return timelines;
  }

  private writeTimeline(
    sessionId: string,
    scope: string,
    turnCount: number,
    turns: ReadonlyArray<{ position: number; payload: string; hash: string }>,
    presentationSequence: number | undefined,
    verifyContiguous: boolean,
  ): number {
    const row = this.sessionRow(sessionId, "timeline_revision, timeline_presentation_sequence");
    if (verifyContiguous && turnCount > 0) {
      // Every prior write maintains contiguous positions [0..existingCount-1], so an O(log N)
      // primary-key seek on MAX(position) tells us which newly grown positions must be supplied.
      const existing = this.database.get(
        "SELECT MAX(position) AS max_position FROM timeline_turns WHERE session_id = ? AND scope = ?",
        sessionId,
        scope,
      );
      const maxPosition = optionalNumber(existing?.max_position);
      const existingCount = maxPosition === undefined ? 0 : maxPosition + 1;
      if (turnCount > existingCount) {
        const provided = new Set<number>();
        for (const turn of turns) {
          provided.add(turn.position);
        }
        for (let position = existingCount; position < turnCount; position += 1) {
          if (!provided.has(position)) {
            throw new Error("The timeline update leaves a gap in the stored turns.");
          }
        }
      }
    }
    for (const turn of turns) {
      this.database.run(
        `INSERT INTO timeline_turns (session_id, scope, position, hash, payload)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (session_id, scope, position) DO UPDATE
         SET hash = excluded.hash, payload = excluded.payload`,
        sessionId,
        scope,
        turn.position,
        turn.hash,
        turn.payload,
      );
    }
    this.database.run(
      "DELETE FROM timeline_turns WHERE session_id = ? AND scope = ? AND position >= ?",
      sessionId,
      scope,
      turnCount,
    );
    if (scope !== MAIN_TIMELINE_SCOPE) {
      return Number(row.timeline_revision);
    }
    const revision = Number(row.timeline_revision) + 1;
    this.database.run(
      `UPDATE sessions SET timeline_revision = ?, timeline_updated_at = ?,
         timeline_presentation_sequence = ? WHERE id = ?`,
      revision,
      Date.now(),
      presentationSequence ?? Number(row.timeline_presentation_sequence),
      sessionId,
    );
    return revision;
  }

  /**
   * Writes the changed turns of a timeline and trims it to `turnCount`. The session's own
   * timeline also advances its revision and presentation cursor; the new revision is returned.
   */
  applyTimeline(sessionId: string, update: TimelineUpdate): number {
    if (!Number.isSafeInteger(update.turnCount) || update.turnCount < 0) {
      throw new Error("Invalid timeline turn count.");
    }
    const turns = update.turns.map(({ position, turn }) => {
      if (!Number.isSafeInteger(position) || position < 0 || position >= update.turnCount) {
        throw new Error("Invalid timeline turn position.");
      }
      const payload = JSON.stringify(turn);
      return { position, payload, hash: hashText(payload) };
    });
    return this.database.transaction(() =>
      this.writeTimeline(
        sessionId,
        update.scope ?? MAIN_TIMELINE_SCOPE,
        update.turnCount,
        turns,
        update.presentationSequence,
        true,
      ),
    );
  }

  /** Makes a stored timeline equal `turns`, rewriting only the turns that differ. */
  replaceTimeline(
    sessionId: string,
    turns: readonly unknown[],
    options: { scope?: string; presentationSequence?: number } = {},
  ): number {
    const scope = options.scope ?? MAIN_TIMELINE_SCOPE;
    return this.database.transaction(() => {
      const stored = new Map(
        this.database
          .all(
            "SELECT position, hash FROM timeline_turns WHERE session_id = ? AND scope = ?",
            sessionId,
            scope,
          )
          .map((turn) => [Number(turn.position), String(turn.hash)]),
      );
      const changed: Array<{ position: number; payload: string; hash: string }> = [];
      for (let position = 0; position < turns.length; position += 1) {
        const turn = turns[position];
        const resolved = resolveCachedJsonHash(turn, timelineTurnHashCache);
        if (stored.get(position) !== resolved.hash) {
          changed.push({
            position,
            payload: resolved.payload ?? JSON.stringify(turn),
            hash: resolved.hash,
          });
        }
      }
      return this.writeTimeline(
        sessionId,
        scope,
        turns.length,
        changed,
        options.presentationSequence,
        false,
      );
    });
  }

  /** Drops subagent timelines whose subagent session ID is not in `scopes`. */
  retainSubagentTimelines(sessionId: string, scopes: readonly string[]): void {
    const keep = new Set(scopes);
    this.database.transaction(() => {
      for (const row of this.database.all(
        "SELECT DISTINCT scope FROM timeline_turns WHERE session_id = ? AND scope <> ''",
        sessionId,
      )) {
        if (!keep.has(String(row.scope))) {
          this.database.run(
            "DELETE FROM timeline_turns WHERE session_id = ? AND scope = ?",
            sessionId,
            String(row.scope),
          );
        }
      }
    });
  }

  /** Gives a session without a timeline an empty one at revision zero. */
  initializeTimeline(sessionId: string): void {
    this.database.run(
      "UPDATE sessions SET timeline_updated_at = ? WHERE id = ? AND timeline_updated_at IS NULL",
      Date.now(),
      sessionId,
    );
  }

  /** Removes every stored timeline of the session and resets its presentation cursor. */
  clearTimeline(sessionId: string): void {
    this.database.transaction(() => {
      this.database.run("DELETE FROM timeline_turns WHERE session_id = ?", sessionId);
      this.database.run(
        `UPDATE sessions SET timeline_updated_at = NULL, timeline_presentation_sequence = 0,
           timeline_revision = timeline_revision + 1 WHERE id = ?`,
        sessionId,
      );
    });
  }

  // Todos

  readTodos(sessionId: string): HostTodoRecord[] {
    const row = this.database.get("SELECT todos FROM sessions WHERE id = ?", sessionId);
    return parseJson<HostTodoRecord[]>(row?.todos) ?? [];
  }

  writeTodos(sessionId: string, records: readonly HostTodoRecord[]): void {
    const result = this.database.run(
      "UPDATE sessions SET todos = ? WHERE id = ?",
      records.length > 0 ? JSON.stringify(records) : null,
      sessionId,
    );
    if (result.changes === 0) {
      throw new Error(`Unknown session: ${sessionId}`);
    }
  }

  readProcessGroupTitles(sessionId: string): ProcessGroupTitle[] {
    return this.database
      .all(
        "SELECT sequence, first_call_id, through_call_id, title FROM process_group_titles WHERE session_id = ? ORDER BY sequence, first_call_id",
        sessionId,
      )
      .map((row) => ({
        sequence: Number(row.sequence),
        firstCallId: String(row.first_call_id),
        throughCallId: String(row.through_call_id),
        title: String(row.title),
      }));
  }

  /** Pin the timeline position before sampling. A later user turn can start during generation. */
  processGroupSequence(sessionId: string): number {
    return Number(this.sessionRow(sessionId, "rewind_next_sequence").rewind_next_sequence) - 1;
  }

  saveProcessGroupTitle(sessionId: string, entry: ProcessGroupTitle): void {
    this.database.run(
      `INSERT INTO process_group_titles (session_id, first_call_id, through_call_id, title, sequence)
       VALUES (?, ?, ?, ?, ?) ON CONFLICT(session_id, sequence, first_call_id) DO UPDATE SET
       through_call_id = excluded.through_call_id, title = excluded.title`,
      sessionId,
      entry.firstCallId,
      entry.throughCallId,
      entry.title,
      entry.sequence,
    );
  }

  clearProcessGroupTitles(sessionId: string, fromSequence = 0): void {
    this.database.run(
      "DELETE FROM process_group_titles WHERE session_id = ? AND sequence >= ?",
      sessionId,
      fromSequence,
    );
  }

  setComposerPredictionSource(sessionId: string, source: StoredComposerPrediction | null): void {
    if (!source) {
      this.database.run("DELETE FROM composer_prediction_sources WHERE session_id = ?", sessionId);
      return;
    }
    if (source.suggestion !== undefined) {
      // A late sample must never replace a newer turn or resurrect a rewound one.
      this.database.run(
        "UPDATE composer_prediction_sources SET resolved = 1, suggestion = ? WHERE session_id = ? AND source_turn_id = ?",
        source.suggestion,
        sessionId,
        source.sourceTurnId,
      );
      return;
    }
    this.database.run(
      `INSERT INTO composer_prediction_sources (session_id, source_turn_id, ended_at)
       VALUES (?, ?, ?) ON CONFLICT(session_id) DO UPDATE SET
       source_turn_id = excluded.source_turn_id, ended_at = excluded.ended_at, resolved = 0, suggestion = NULL`,
      sessionId,
      source.sourceTurnId,
      source.endedAt,
    );
  }

  readComposerPredictionSource(sessionId: string): StoredComposerPrediction | undefined {
    const row = this.database.get(
      "SELECT source_turn_id, ended_at, resolved, suggestion FROM composer_prediction_sources WHERE session_id = ?",
      sessionId,
    );
    return row
      ? {
          sourceTurnId: String(row.source_turn_id),
          endedAt: Number(row.ended_at),
          ...(row.resolved === 1
            ? { suggestion: row.suggestion === null ? null : String(row.suggestion) }
            : {}),
        }
      : undefined;
  }

  /** Native agents are independent sessions. Forks expose their histories to the
   * viewer as settled archives without creating another live collaboration tree. */
  private nativeForkChildren(sessionId: string) {
    const rows = this.database.all(
      `WITH RECURSIVE links AS (
         SELECT id, json_extract(origin, '$.subagentOrigin.parentSessionId') AS parent
         FROM sessions WHERE initialized = 1 AND kind = 'subagent'
       ), descendants(id) AS (
         SELECT ?
         UNION
         SELECT links.id FROM links JOIN descendants ON links.parent = descendants.id
       )
       SELECT ${SESSION_COLUMNS}, history_head, runtime_state FROM sessions
       WHERE id IN (SELECT id FROM descendants) AND id <> ? ORDER BY created_at, id`,
      sessionId,
      sessionId,
    );
    return rows.map((row) => {
      const child = sessionFromRow(row);
      const { parentSessionId, parentToolCallId } = child.origin!.subagentOrigin!;
      const summary: SubagentSessionArchiveEntry["summary"] = {
        sessionId: child.id,
        parentToolCallId:
          parentSessionId === sessionId
            ? parentToolCallId
            : nestedThreadCallId(parentSessionId, parentToolCallId),
        title: child.title?.trim() || "SubAgent",
        status: "completed",
        startedAtUnixMs: child.createdAtUnixMs,
        updatedAtUnixMs: child.updatedAtUnixMs,
        completedAtUnixMs: child.updatedAtUnixMs,
        ...(child.worktreePath ? { worktreePath: child.worktreePath } : {}),
        ...(child.worktreeBranch ? { worktreeBranch: child.worktreeBranch } : {}),
      };
      const notifications = parseJson<ChatArchive>(row.runtime_state)?.backgroundTaskNotifications;
      return {
        state: {
          summary,
          ...(notifications ? { backgroundTaskNotifications: notifications } : {}),
        },
        head: optionalNumber(row.history_head) ?? null,
      };
    });
  }

  readForkArchive(sessionId: string): ChatArchive {
    const archive = this.readArchive(sessionId);
    const children = (archive.subagentSessions ??= []);
    const archived = new Set(children.map(({ summary }) => summary.sessionId));
    for (const { state, head } of this.nativeForkChildren(sessionId)) {
      if (!archived.has(state.summary.sessionId)) {
        children.push({ ...state, llmHistory: this.readHistory(head) });
      }
    }
    return archive;
  }

  /** Pin child history under the parent's ownership so deleting or compacting a
   * child cannot invalidate a reply. Reuse the common prefix across replies. */
  private pinNativeForkChildren(sessionId: string, subagents: RewindSubagentState[]): void {
    const children = this.nativeForkChildren(sessionId);
    if (!children.length) return;
    const previous = this.database.get(
      "SELECT state FROM session_fork_points WHERE session_id = ? ORDER BY sequence DESC LIMIT 1",
      sessionId,
    );
    const heads = new Map(
      parseJson<RewindCheckpointState>(previous?.state)?.subagents.map((child) => [
        child.subagentSessionId,
        child.historyHead,
      ]),
    );
    const archived = new Set(subagents.map((child) => child.subagentSessionId));
    for (const { state, head } of children) {
      const subagentSessionId = state.summary.sessionId;
      if (archived.has(subagentSessionId)) continue;
      const source = this.historyChain(head);
      const pinned = this.historyChain(heads.get(subagentSessionId) ?? null);
      let historyHead: number | null = null;
      let shared = 0;
      while (shared < source.length && source[shared]!.hash === pinned[shared]?.hash) {
        historyHead = pinned[shared++]!.id;
      }
      for (const entry of source.slice(shared)) {
        historyHead = this.database.run(
          `INSERT INTO history_entries (session_id, parent_id, hash, payload)
           SELECT ?, ?, hash, payload FROM history_entries WHERE id = ?`,
          sessionId,
          historyHead,
          entry.id,
        ).lastInsertRowid;
      }
      subagents.push({
        subagentSessionId,
        position: subagents.length,
        state: JSON.stringify(state),
        historyHead,
      });
    }
  }

  /** Pin the exact model chain and side state before subsequent compaction or background work. */
  saveForkPoint(sessionId: string, key: ForkPointKey): void {
    this.database.transaction(() => {
      const point = this.captureRewindPoint(sessionId);
      if (point.historyHead === null) return;
      this.pinNativeForkChildren(sessionId, point.state.subagents);
      this.database.run(
        `INSERT INTO session_fork_points (session_id, sequence, answer_hash, history_head, state)
         VALUES (?, ?, ?, ?, ?)`,
        sessionId,
        point.sequence,
        forkPointHash(key),
        point.historyHead,
        JSON.stringify(point.state),
      );
    });
  }

  /** Repeated final answers are matched from the newest, within their source user turn. */
  readForkPoint(
    sessionId: string,
    anchor: {
      answer: ForkPointKey;
      newerOccurrences: number;
      after: number;
      before: number;
    },
  ): { archive: ChatArchive; todos: HostTodoRecord[]; sequence: number } | undefined {
    const row = this.database.get(
      `SELECT sequence, history_head, state FROM session_fork_points
       WHERE session_id = ? AND answer_hash = ? AND sequence > ? AND sequence < ?
       ORDER BY sequence DESC LIMIT 1 OFFSET ?`,
      sessionId,
      forkPointHash(anchor.answer),
      anchor.after,
      anchor.before,
      anchor.newerOccurrences,
    );
    // A later rewind checkpoint cannot disambiguate consecutive manual compactions.
    if (!row && typeof anchor.answer !== "string") return undefined;
    // Sessions predating reply checkpoints may still have the exact pre-next-turn snapshot.
    const checkpoint =
      row ??
      this.database.get(
        "SELECT sequence, history_head, state FROM rewind_checkpoints WHERE session_id = ? AND sequence = ?",
        sessionId,
        anchor.before,
      );
    if (!checkpoint) return undefined;
    const state = JSON.parse(String(checkpoint.state)) as RewindCheckpointState;
    const archive: ChatArchive = {
      messages: [],
      assistantAux: [],
      llmHistory: this.readHistory(optionalNumber(checkpoint.history_head) ?? null),
      subagentSessions: state.subagents.map((child) => ({
        ...(JSON.parse(child.state) as Omit<SubagentSessionArchiveEntry, "llmHistory">),
        llmHistory: this.readHistory(child.historyHead),
      })),
      ...archiveRuntimeState(state.runtimeState),
    };
    return { archive, todos: state.todos, sequence: Number(checkpoint.sequence) };
  }

  /** Rebase pinned heads onto the new session's own history. A source deletion must never
   * collect entries needed by a fork, including chains replaced by an earlier compaction. */
  copyForkPoints(sourceId: string, targetId: string, through = Number.MAX_SAFE_INTEGER): void {
    const heads = new Map<number, number>();
    const copyHead = (head: number | null): number | null => {
      if (head === null) return null;
      const missing: SqlRow[] = [];
      let current: number | null = head;
      while (current !== null && !heads.has(current)) {
        const row: SqlRow | undefined = this.database.get(
          "SELECT id, parent_id, hash, payload FROM history_entries WHERE session_id = ? AND id = ?",
          sourceId,
          current,
        );
        if (!row) throw new Error("Missing session history for fork.");
        missing.push(row);
        current = optionalNumber(row.parent_id) ?? null;
      }
      let parent = current === null ? null : heads.get(current)!;
      for (const row of missing.reverse()) {
        parent = this.database.run(
          "INSERT INTO history_entries (session_id, parent_id, hash, payload) VALUES (?, ?, ?, ?)",
          targetId,
          parent,
          String(row.hash),
          String(row.payload),
        ).lastInsertRowid;
        heads.set(Number(row.id), parent);
      }
      return parent;
    };
    this.database.run(
      `INSERT INTO process_group_titles (session_id, first_call_id, through_call_id, title, sequence)
       SELECT ?, first_call_id, through_call_id, title, sequence FROM process_group_titles
       WHERE session_id = ? AND sequence <= ?`,
      targetId,
      sourceId,
      through,
    );
    const points = this.database.all(
      "SELECT sequence, answer_hash, history_head, state FROM session_fork_points WHERE session_id = ? AND sequence <= ? ORDER BY sequence",
      sourceId,
      through,
    );
    for (const point of points) {
      const state = JSON.parse(String(point.state)) as RewindCheckpointState;
      for (const child of state.subagents) child.historyHead = copyHead(child.historyHead);
      this.database.run(
        "INSERT INTO session_fork_points (session_id, sequence, answer_hash, history_head, state) VALUES (?, ?, ?, ?, ?)",
        targetId,
        Number(point.sequence),
        String(point.answer_hash),
        copyHead(Number(point.history_head)),
        JSON.stringify(state),
      );
    }
    // An interrupted turn can leave titles beyond the last completed reply. Reserve those
    // sequences too, while retaining the last common history prefix for saveArchive.
    const latest = points.at(-1);
    this.database.run(
      `UPDATE sessions SET rewind_next_sequence = MAX(rewind_next_sequence, ?,
         COALESCE((SELECT MAX(sequence) + 1 FROM process_group_titles WHERE session_id = ?), 1)),
         history_head = COALESCE(?, history_head) WHERE id = ?`,
      latest ? Number(latest.sequence) + 1 : 1,
      targetId,
      latest ? heads.get(Number(latest.history_head))! : null,
      targetId,
    );
  }

  // Rewind

  /**
   * Captures the session as it is now, before a user turn changes it. The point reserves a
   * rewind sequence so file changes recorded during the turn sort after it.
   */
  captureRewindPoint(sessionId: string): RewindPoint {
    return this.database.transaction(() => {
      const row = this.sessionRow(sessionId, "history_head, runtime_state, rewind_next_sequence");
      const sequence = Number(row.rewind_next_sequence);
      this.database.run(
        "UPDATE sessions SET rewind_next_sequence = ? WHERE id = ?",
        sequence + 1,
        sessionId,
      );
      return {
        sequence,
        historyHead: optionalNumber(row.history_head) ?? null,
        state: {
          subagents: this.database
            .all(
              `SELECT subagent_session_id, position, state, history_head FROM subagent_sessions
               WHERE session_id = ? ORDER BY position`,
              sessionId,
            )
            .map((subagent) => ({
              subagentSessionId: String(subagent.subagent_session_id),
              position: Number(subagent.position),
              state: String(subagent.state),
              historyHead: optionalNumber(subagent.history_head) ?? null,
            })),
          todos: this.readTodos(sessionId),
          runtimeState: optionalText(row.runtime_state) ?? null,
        },
      };
    });
  }

  /**
   * Stores a captured point as the checkpoint of a user message. `timelineTurns` is the number
   * of timeline turns that precede the message. A message has at most one checkpoint.
   */
  saveRewindCheckpoint(
    sessionId: string,
    input: { point: RewindPoint; messageId: number; messageIndex: number; timelineTurns: number },
  ): RewindCheckpointMetadata {
    const checkpoint: RewindCheckpointMetadata = {
      id: randomUUID(),
      messageId: input.messageId,
      messageIndex: input.messageIndex,
      sequence: input.point.sequence,
      createdAtUnixMs: Date.now(),
    };
    this.database.transaction(() => {
      this.database.run(
        "DELETE FROM rewind_checkpoints WHERE session_id = ? AND message_id = ?",
        sessionId,
        input.messageId,
      );
      this.database.run(
        `INSERT INTO rewind_checkpoints (session_id, id, sequence, message_id, message_index,
           created_at, history_head, timeline_turns, state)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        sessionId,
        checkpoint.id,
        checkpoint.sequence,
        checkpoint.messageId,
        checkpoint.messageIndex,
        checkpoint.createdAtUnixMs,
        input.point.historyHead,
        input.timelineTurns,
        JSON.stringify(input.point.state),
      );
    });
    return checkpoint;
  }

  listRewindCheckpoints(sessionId: string): RewindCheckpointMetadata[] {
    return this.database
      .all(
        `SELECT id, message_id, message_index, sequence, created_at FROM rewind_checkpoints
         WHERE session_id = ? ORDER BY sequence`,
        sessionId,
      )
      .map(checkpointFromRow);
  }

  private blobPath(sessionId: string, hash: string): string {
    return path.join(sessionBlobsDir(this.spiritDataDir, sessionId), hash);
  }

  /** Stores a file's content once per session and returns its hash. */
  private async storeFileContent(sessionId: string, content: string): Promise<string> {
    const hash = createHash("sha256").update(content, "utf8").digest("hex");
    if (
      this.database.get(
        "SELECT 1 FROM file_contents WHERE session_id = ? AND hash = ?",
        sessionId,
        hash,
      )
    ) {
      return hash;
    }
    const bytes = Buffer.from(content, "utf8");
    const inline = bytes.length <= INLINE_FILE_CONTENT_MAX_BYTES;
    if (!inline) {
      const target = this.blobPath(sessionId, hash);
      await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
      const temporary = `${target}.${randomBytes(6).toString("hex")}.tmp`;
      const handle = await open(temporary, "wx", 0o600);
      try {
        try {
          await handle.writeFile(bytes);
          await handle.sync();
        } finally {
          await handle.close();
        }
        await rename(temporary, target);
      } catch (error) {
        await unlink(temporary).catch(() => {});
        throw error;
      }
    }
    this.database.run(
      `INSERT INTO file_contents (session_id, hash, size, content) VALUES (?, ?, ?, ?)
       ON CONFLICT (session_id, hash) DO NOTHING`,
      sessionId,
      hash,
      bytes.length,
      inline ? bytes : null,
    );
    return hash;
  }

  /** Records a tool-written file change so a later rewind can restore the file. */
  async recordFileChange(
    sessionId: string,
    change: HostRecordedFileChange,
  ): Promise<StoredFileChange> {
    const beforeHash =
      change.before.content !== undefined
        ? await this.storeFileContent(sessionId, change.before.content)
        : null;
    const afterHash =
      change.after.content !== undefined
        ? await this.storeFileContent(sessionId, change.after.content)
        : null;
    const { content: _before, ...before } = change.before;
    const { content: _after, ...after } = change.after;
    const id = randomUUID();
    const sequence = this.database.transaction(() => {
      const row = this.sessionRow(sessionId, "rewind_next_sequence");
      const next = Number(row.rewind_next_sequence);
      this.database.run(
        "UPDATE sessions SET rewind_next_sequence = ? WHERE id = ?",
        next + 1,
        sessionId,
      );
      this.database.run(
        `INSERT INTO rewind_file_changes (session_id, id, sequence, record, before_hash, after_hash)
         VALUES (?, ?, ?, ?, ?, ?)`,
        sessionId,
        id,
        next,
        JSON.stringify({ ...change, id, before, after }),
        beforeHash,
        afterHash,
      );
      return next;
    });
    return { ...change, id, sequence };
  }

  /** File changes recorded after `sequence`, oldest first, with their file contents. */
  async listFileChangesAfter(sessionId: string, sequence: number): Promise<StoredFileChange[]> {
    const rows = this.database.all(
      `SELECT c.sequence, c.record,
              c.before_hash,
              bc.hash AS before_found_hash,
              bc.content AS before_content,
              c.after_hash,
              ac.hash AS after_found_hash,
              ac.content AS after_content
       FROM rewind_file_changes AS c
       LEFT JOIN file_contents AS bc
         ON bc.session_id = c.session_id AND bc.hash = c.before_hash
       LEFT JOIN file_contents AS ac
         ON ac.session_id = c.session_id AND ac.hash = c.after_hash
       WHERE c.session_id = ? AND c.sequence > ?
       ORDER BY c.sequence`,
      sessionId,
      sequence,
    );
    if (rows.length === 0) {
      return [];
    }

    const decodedByHash = new Map<string, string>();
    const externalHashes: string[] = [];
    const queuedExternal = new Set<string>();

    const registerContent = (
      hash: string | undefined,
      foundHash: SqlValue | undefined,
      inlineContent: SqlValue | undefined,
    ): void => {
      if (!hash) {
        return;
      }
      if (foundHash === null || foundHash === undefined) {
        throw new Error(`Missing rewind file content: ${hash}`);
      }
      if (decodedByHash.has(hash) || queuedExternal.has(hash)) {
        return;
      }
      if (inlineContent instanceof Uint8Array) {
        decodedByHash.set(hash, Buffer.from(inlineContent).toString("utf8"));
      } else {
        queuedExternal.add(hash);
        externalHashes.push(hash);
      }
    };

    const parsedRows = rows.map((row) => {
      const beforeHash = optionalText(row.before_hash);
      const afterHash = optionalText(row.after_hash);
      registerContent(beforeHash, row.before_found_hash, row.before_content);
      registerContent(afterHash, row.after_found_hash, row.after_content);
      return {
        sequence: Number(row.sequence),
        record: JSON.parse(String(row.record)) as StoredFileChange,
        beforeHash,
        afterHash,
      };
    });

    if (externalHashes.length > 0) {
      let nextIndex = 0;
      const workerCount = Math.min(MAX_CONCURRENT_BLOB_READS, externalHashes.length);
      await Promise.all(
        Array.from({ length: workerCount }, async () => {
          while (nextIndex < externalHashes.length) {
            const hash = externalHashes[nextIndex]!;
            nextIndex += 1;
            const content = await readFile(this.blobPath(sessionId, hash), "utf8");
            decodedByHash.set(hash, content);
          }
        }),
      );
    }

    return parsedRows.map(({ sequence: rowSequence, record, beforeHash, afterHash }) => ({
      ...record,
      sequence: rowSequence,
      before: {
        ...record.before,
        ...(beforeHash ? { content: decodedByHash.get(beforeHash)! } : {}),
      },
      after: {
        ...record.after,
        ...(afterHash ? { content: decodedByHash.get(afterHash)! } : {}),
      },
    }));
  }

  /**
   * Moves the session back to a checkpoint: history, subagents, todos, and the timeline return
   * to the state before the checkpoint's message, and the checkpoint and everything recorded
   * after it are discarded. Restoring the files themselves is the caller's job and happens
   * first, using {@link listFileChangesAfter}.
   */
  async rewindToCheckpoint(sessionId: string, checkpointId: string): Promise<RewindRestoreResult> {
    const removedHashes = this.database.transaction(() => {
      const checkpoint = this.database.get(
        `SELECT sequence, history_head, timeline_turns, state FROM rewind_checkpoints
         WHERE session_id = ? AND id = ?`,
        sessionId,
        checkpointId,
      );
      if (!checkpoint) {
        throw new Error(`Unknown rewind checkpoint: ${checkpointId}`);
      }
      const sequence = Number(checkpoint.sequence);
      this.clearProcessGroupTitles(sessionId, sequence);
      const state = JSON.parse(String(checkpoint.state)) as RewindCheckpointState;

      this.database.run("DELETE FROM subagent_sessions WHERE session_id = ?", sessionId);
      for (const subagent of state.subagents) {
        this.database.run(
          `INSERT INTO subagent_sessions (session_id, subagent_session_id, position, state, history_head)
           VALUES (?, ?, ?, ?, ?)`,
          sessionId,
          subagent.subagentSessionId,
          subagent.position,
          subagent.state,
          subagent.historyHead,
        );
      }
      this.database.run(
        `UPDATE sessions SET history_head = ?, runtime_state = ?, todos = ?,
           timeline_revision = timeline_revision + 1, timeline_updated_at = ?,
           timeline_presentation_sequence = presentation_sequence
         WHERE id = ?`,
        optionalNumber(checkpoint.history_head) ?? null,
        state.runtimeState,
        state.todos.length > 0 ? JSON.stringify(state.todos) : null,
        Date.now(),
        sessionId,
      );
      this.database.run(
        "DELETE FROM timeline_turns WHERE session_id = ? AND scope = '' AND position >= ?",
        sessionId,
        Number(checkpoint.timeline_turns),
      );
      this.database.run("DELETE FROM presentation_events WHERE session_id = ?", sessionId);
      this.database.run(
        "DELETE FROM rewind_checkpoints WHERE session_id = ? AND sequence >= ?",
        sessionId,
        sequence,
      );
      this.database.run(
        "DELETE FROM session_fork_points WHERE session_id = ? AND sequence >= ?",
        sessionId,
        sequence,
      );
      this.setComposerPredictionSource(sessionId, null);
      this.database.run(
        "DELETE FROM rewind_file_changes WHERE session_id = ? AND sequence > ?",
        sessionId,
        sequence,
      );
      this.collectUnreachableHistory(sessionId);
      return this.collectUnreferencedFileContents(sessionId);
    });
    await Promise.all(
      removedHashes.map((hash) => rm(this.blobPath(sessionId, hash), { force: true })),
    );
    return {
      archive: this.readArchive(sessionId),
      timeline: this.readTimeline(sessionId) ?? {
        revision: 0,
        updatedAtUnixMs: Date.now(),
        presentationSequence: 0,
        turns: [],
      },
      todos: this.readTodos(sessionId),
      checkpoints: this.listRewindCheckpoints(sessionId),
    };
  }

  /** Deletes file contents no recorded change refers to; returns the hashes kept as blob files. */
  private collectUnreferencedFileContents(sessionId: string): string[] {
    const deleted = this.database.all(
      `DELETE FROM file_contents
       WHERE session_id = ?1 AND hash NOT IN (
         SELECT before_hash FROM rewind_file_changes WHERE session_id = ?1 AND before_hash IS NOT NULL
         UNION
         SELECT after_hash FROM rewind_file_changes WHERE session_id = ?1 AND after_hash IS NOT NULL
       )
       RETURNING hash, content IS NULL AS is_blob`,
      sessionId,
    );
    const blobs: string[] = [];
    for (const row of deleted) {
      if (row.is_blob === 1) {
        blobs.push(String(row.hash));
      }
    }
    return blobs;
  }

  // Background tasks

  /** Inserts a task record; returns false when the ID is already taken. */
  insertBackgroundTask(sessionId: string, record: BackgroundTaskRecord): boolean {
    const result = this.database.run(
      `INSERT INTO background_tasks (session_id, id, record) VALUES (?, ?, ?)
       ON CONFLICT (session_id, id) DO NOTHING`,
      sessionId,
      record.id,
      JSON.stringify(record),
    );
    if (result.changes > 0) {
      this.backgroundTaskVersion += 1;
      return true;
    }
    return false;
  }

  getBackgroundTask(sessionId: string, taskId: string): BackgroundTaskRecord | undefined {
    const row = this.database.get(
      "SELECT record FROM background_tasks WHERE session_id = ? AND id = ?",
      sessionId,
      taskId,
    );
    return parseJson<BackgroundTaskRecord>(row?.record);
  }

  updateBackgroundTask(sessionId: string, record: BackgroundTaskRecord): void {
    const result = this.database.run(
      "UPDATE background_tasks SET record = ? WHERE session_id = ? AND id = ?",
      JSON.stringify(record),
      sessionId,
      record.id,
    );
    if (result.changes === 0) {
      throw new Error(`Unknown background task: ${record.id}`);
    }
    this.backgroundTaskVersion += 1;
  }

  deleteBackgroundTask(sessionId: string, taskId: string): void {
    const result = this.database.run(
      "DELETE FROM background_tasks WHERE session_id = ? AND id = ?",
      sessionId,
      taskId,
    );
    if (result.changes > 0) {
      this.backgroundTaskVersion += 1;
    }
  }

  listBackgroundTasks(sessionId: string): BackgroundTaskRecord[] {
    return this.database
      .all("SELECT record FROM background_tasks WHERE session_id = ? ORDER BY id", sessionId)
      .map((row) => JSON.parse(String(row.record)) as BackgroundTaskRecord);
  }

  // Leases

  /**
   * Claims the session for one runtime. A lease held by a dead owner is taken over; the
   * compare-and-swap on its token keeps that takeover atomic across processes.
   */
  async acquireLease(
    sessionId: string,
    owner: SessionLeaseOwner,
    isOwnerAlive: (owner: SessionLeaseOwner) => Promise<boolean>,
  ): Promise<SessionLease> {
    const token = randomUUID();
    const inserted = this.database.run(
      `INSERT INTO session_leases (session_id, token, owner_id, owner_pid) VALUES (?, ?, ?, ?)
       ON CONFLICT (session_id) DO NOTHING`,
      sessionId,
      token,
      owner.id,
      owner.pid,
    );
    if (inserted.changes === 0) {
      const previous = this.database.get(
        "SELECT token, owner_id, owner_pid FROM session_leases WHERE session_id = ?",
        sessionId,
      );
      if (!previous) {
        throw new Error("Session ownership changed while opening. Retry the operation.");
      }
      if (await isOwnerAlive({ id: String(previous.owner_id), pid: Number(previous.owner_pid) })) {
        throw new Error("This session is active in another runtime. Reconnect to that host.");
      }
      const replaced = this.database.run(
        `UPDATE session_leases SET token = ?, owner_id = ?, owner_pid = ?
         WHERE session_id = ? AND token = ?`,
        token,
        owner.id,
        owner.pid,
        sessionId,
        String(previous.token),
      );
      if (replaced.changes !== 1) {
        throw new Error("Session ownership changed while opening. Retry the operation.");
      }
    }
    return {
      release: () => {
        this.database.run(
          "DELETE FROM session_leases WHERE session_id = ? AND token = ?",
          sessionId,
          token,
        );
      },
    };
  }

  // Whole sessions

  /** Everything stored for a session, for export and debugging. */
  async exportSession(sessionId: string): Promise<StoredSessionExport> {
    const timeline = this.readTimeline(sessionId);
    const { requestSource: _requestSource, modelRef, ...session } = this.requireSession(sessionId);
    const exported: StoredSessionExport["session"] = session;
    if (modelRef) {
      const { instanceHash: _instanceHash, ...publicModel } = modelRef;
      exported.modelRef = publicModel;
    }
    return {
      session: exported,
      archive: this.readArchive(sessionId),
      presentation: this.readPresentation(sessionId),
      ...(timeline ? { timeline } : {}),
      subagentTimelines: this.readSubagentTimelines(sessionId),
      todos: this.readTodos(sessionId),
      rewind: {
        checkpoints: this.listRewindCheckpoints(sessionId),
        fileChanges: await this.listFileChangesAfter(sessionId, 0),
      },
      backgroundTasks: this.listBackgroundTasks(sessionId),
    };
  }
}

const stores = new Map<string, SessionStore>();

/** The shared store of a data directory in this process. */
export function openSessionStore(spiritDataDir: string): SessionStore {
  const key = path.resolve(spiritDataDir);
  let store = stores.get(key);
  if (!store) {
    store = new SessionStore(key);
    stores.set(key, store);
  }
  return store;
}

/** Closes and forgets a data directory's store; the next open reconnects. */
export function closeSessionStore(spiritDataDir: string): void {
  const key = path.resolve(spiritDataDir);
  stores.get(key)?.close();
  stores.delete(key);
}
