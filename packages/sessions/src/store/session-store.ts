import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm, unlink } from "node:fs/promises";
import path from "node:path";

import type {
  AgentMode,
  BackgroundTaskRecord,
  ChatArchive,
  SubagentSessionArchiveEntry,
} from "@spiritagent/agent-core";
import type { WorkLocationKind } from "@spiritagent/api/work-location";
import type { ModelRef } from "@spiritagent/config";
import type { HostRecordedFileChange } from "@spiritagent/workspace";

import type {
  RuntimePresentationEntry,
  RuntimePresentationState,
} from "../runtime-presentation.js";
import type {
  StoredSessionKind,
  StoredSessionOrigin,
  StoredSessionTitleSource,
} from "@spiritagent/api/stored-sessions";
import type { HostTodoRecord } from "@spiritagent/api/tools";

import { SessionDatabase, type SqlRow, type SqlValue } from "./database.js";
import { assertSessionId } from "../session-id.js";
import { sessionBlobsDir, sessionFilesDir, sessionsDatabasePath } from "./paths.js";

export type { StoredSessionKind, StoredSessionOrigin } from "@spiritagent/api/stored-sessions";

export type StoredSessionApprovalLevel = "default" | "bypass-approval";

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
  agentMode: AgentMode;
  modelRef?: ModelRef;
  approvalLevel?: StoredSessionApprovalLevel;
  loopEnabled: boolean;
  activePlanPath?: string;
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
  agentMode?: AgentMode;
  modelRef?: ModelRef;
  approvalLevel?: StoredSessionApprovalLevel;
  activePlanPath?: string;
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
  agentMode?: AgentMode;
  modelRef?: ModelRef | null;
  approvalLevel?: StoredSessionApprovalLevel | null;
  loopEnabled?: boolean;
  activePlanPath?: string | null;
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
  loopEnabled: boolean;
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
  session: StoredSession;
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
const MAX_HASH_SNAPSHOT_NODES = 4096;

const SESSION_COLUMNS = `id, kind, workspace_root, title, title_source, git_branch, work_location,
  worktree_path, worktree_branch, agent_mode, model_ref, approval_level, loop_enabled,
  active_plan_path, pinned_at, created_at, updated_at, origin, initialized, client_state`;

function hashText(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("base64url").slice(0, 22);
}

type IdentitySnapshotNode =
  | { kind: "primitive"; value: string | number | boolean | null | undefined }
  | { kind: "array"; items: IdentitySnapshotNode[] }
  | { kind: "object"; keys: string[]; values: IdentitySnapshotNode[] };

interface CachedJsonHash {
  hash: string;
  snapshot: IdentitySnapshotNode;
}

const historyEntryHashCache = new WeakMap<object, CachedJsonHash>();
const timelineTurnHashCache = new WeakMap<object, CachedJsonHash>();

function captureIdentitySnapshot(
  value: unknown,
  budget: { remaining: number },
): IdentitySnapshotNode | null {
  if (
    value === null ||
    value === undefined ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return { kind: "primitive", value };
  }
  if (typeof value !== "object") {
    return null;
  }
  if (budget.remaining <= 0) {
    return null;
  }
  budget.remaining -= 1;
  if (Array.isArray(value)) {
    if (Object.getPrototypeOf(value) !== Array.prototype || "toJSON" in value) {
      return null;
    }
    const items: IdentitySnapshotNode[] = [];
    for (let index = 0; index < value.length; index += 1) {
      const child = captureIdentitySnapshot(value[index], budget);
      if (!child) {
        return null;
      }
      items.push(child);
    }
    return { kind: "array", items };
  }
  const proto: unknown = Object.getPrototypeOf(value);
  if ((proto !== Object.prototype && proto !== null) || "toJSON" in value) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  const values: IdentitySnapshotNode[] = [];
  for (let index = 0; index < keys.length; index += 1) {
    const child = captureIdentitySnapshot(record[keys[index]!], budget);
    if (!child) {
      return null;
    }
    values.push(child);
  }
  return { kind: "object", keys, values };
}

function matchesIdentitySnapshot(value: unknown, node: IdentitySnapshotNode): boolean {
  if (node.kind === "primitive") {
    return Object.is(value, node.value);
  }
  if (typeof value !== "object" || value === null) {
    return false;
  }
  if (node.kind === "array") {
    if (
      !Array.isArray(value) ||
      value.length !== node.items.length ||
      Object.getPrototypeOf(value) !== Array.prototype ||
      "toJSON" in value
    ) {
      return false;
    }
    for (let index = 0; index < node.items.length; index += 1) {
      if (!matchesIdentitySnapshot(value[index], node.items[index]!)) {
        return false;
      }
    }
    return true;
  }
  if (Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  if ((proto !== Object.prototype && proto !== null) || "toJSON" in value) {
    return false;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== node.keys.length) {
    return false;
  }
  for (let index = 0; index < keys.length; index += 1) {
    const key = keys[index]!;
    if (key !== node.keys[index] || !matchesIdentitySnapshot(record[key], node.values[index]!)) {
      return false;
    }
  }
  return true;
}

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
  const modelRef = parseJson<ModelRef>(row.model_ref);
  const approvalLevel = optionalText(row.approval_level) as StoredSessionApprovalLevel | undefined;
  const activePlanPath = optionalText(row.active_plan_path);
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
    agentMode: String(row.agent_mode) as AgentMode,
    ...(modelRef ? { modelRef } : {}),
    ...(approvalLevel ? { approvalLevel } : {}),
    loopEnabled: row.loop_enabled === 1,
    ...(activePlanPath ? { activePlanPath } : {}),
    ...(pinnedAtUnixMs !== undefined ? { pinnedAtUnixMs } : {}),
    createdAtUnixMs: Number(row.created_at),
    updatedAtUnixMs: Number(row.updated_at),
    ...(origin ? { origin } : {}),
    initialized: row.initialized === 1,
    ...(clientState ? { clientState } : {}),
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

  constructor(readonly spiritDataDir: string) {
    this.database = new SessionDatabase(sessionsDatabasePath(spiritDataDir));
  }

  close(): void {
    this.database.close();
  }

  transaction<T>(work: () => T): T {
    return this.database.transaction(work);
  }

  // Sessions

  createSession(input: CreateStoredSessionInput): StoredSession {
    const now = Date.now();
    const createdAt = input.createdAtUnixMs ?? now;
    this.database.run(
      `INSERT INTO sessions (id, kind, workspace_root, title, title_source,
         git_branch, work_location, worktree_path, worktree_branch, agent_mode, model_ref,
         approval_level, active_plan_path, pinned_at, created_at, updated_at, origin, client_state)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      assertSessionId(input.id),
      input.kind ?? "default",
      input.workspaceRoot,
      input.title ?? null,
      input.titleSource ?? null,
      input.gitBranch ?? null,
      input.workLocation ?? null,
      input.worktreePath ?? null,
      input.worktreeBranch ?? null,
      input.agentMode ?? "agent",
      jsonOrNull(input.modelRef),
      input.approvalLevel ?? null,
      input.activePlanPath ?? null,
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
    set("agent_mode", patch.agentMode);
    set("model_ref", patch.modelRef === undefined ? undefined : jsonOrNull(patch.modelRef));
    set("approval_level", patch.approvalLevel);
    set("loop_enabled", patch.loopEnabled === undefined ? undefined : Number(patch.loopEnabled));
    set("active_plan_path", patch.activePlanPath);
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

  /**
   * Initialized sessions, most recently active first. Reads session rows only: no history or
   * timeline payload is touched.
   */
  listSessions(
    filter: { kinds?: readonly StoredSessionKind[]; workspaceRoot?: string } = {},
  ): StoredSession[] {
    const kinds = filter.kinds ?? ["default", "automation"];
    if (kinds.length === 0) {
      return [];
    }
    const conditions = ["initialized = 1", `kind IN (${kinds.map(() => "?").join(", ")})`];
    const params: SqlValue[] = [...kinds];
    if (filter.workspaceRoot !== undefined) {
      conditions.push("workspace_root = ?");
      params.push(filter.workspaceRoot);
    }
    return this.database
      .all(
        `SELECT ${SESSION_COLUMNS} FROM sessions WHERE ${conditions.join(" AND ")}
         ORDER BY updated_at DESC, id`,
        ...params,
      )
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

  /** Removes the session's rows and its files. Resolves to false for an unknown session. */
  async deleteSession(sessionId: string): Promise<boolean> {
    assertSessionId(sessionId);
    const deleted = this.database.transaction(() => {
      this.database.run("DELETE FROM session_leases WHERE session_id = ?", sessionId);
      return this.database.run("DELETE FROM sessions WHERE id = ?", sessionId).changes > 0;
    });
    await Promise.all([
      rm(sessionFilesDir(this.spiritDataDir, sessionId), { recursive: true, force: true }),
      rm(sessionBlobsDir(this.spiritDataDir, sessionId), { recursive: true, force: true }),
    ]);
    return deleted;
  }

  // History

  /** Entry IDs and hashes of the chain ending at `head`, oldest first. */
  private historyChain(head: number | null): Array<{ id: number; hash: string }> {
    if (head === null) {
      return [];
    }
    return this.database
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
    }
    return { head: nextHead, diverged: shared < chain.length };
  }

  /** Deletes history entries no head reaches: the session's, a subagent's, or a checkpoint's. */
  private collectUnreachableHistory(sessionId: string): void {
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
    const row = this.sessionRow(
      sessionId,
      "history_head, loop_enabled, approval_level, runtime_state",
    );
    const runtimeState =
      parseJson<Pick<ChatArchive, "backgroundTaskNotifications" | "nestedAgentsSeen">>(
        row.runtime_state,
      ) ?? {};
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
      loopEnabled: row.loop_enabled === 1,
      ...(approvalLevel ? { approvalLevel } : {}),
    };
  }

  /** Persists a runtime archive, writing only history entries the session does not hold yet. */
  saveArchive(sessionId: string, archive: ChatArchive): void {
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
        ...(archive.backgroundTaskNotifications?.length
          ? { backgroundTaskNotifications: archive.backgroundTaskNotifications }
          : {}),
        ...(archive.nestedAgentsSeen && Object.keys(archive.nestedAgentsSeen).length > 0
          ? { nestedAgentsSeen: archive.nestedAgentsSeen }
          : {}),
      };
      this.database.run(
        "UPDATE sessions SET history_head = ?, loop_enabled = ?, runtime_state = ? WHERE id = ?",
        main.head,
        Number(archive.loopEnabled === true),
        Object.keys(runtimeState).length > 0 ? JSON.stringify(runtimeState) : null,
        sessionId,
      );
      if (diverged) {
        this.collectUnreachableHistory(sessionId);
      }
    });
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

  private readTimelineTurns(sessionId: string, scope: string): unknown[] {
    return this.database
      .all(
        "SELECT payload FROM timeline_turns WHERE session_id = ? AND scope = ? ORDER BY position",
        sessionId,
        scope,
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
  ): number {
    const row = this.sessionRow(sessionId, "timeline_revision, timeline_presentation_sequence");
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
    const stored = this.database.get(
      "SELECT COUNT(*) AS turns FROM timeline_turns WHERE session_id = ? AND scope = ?",
      sessionId,
      scope,
    );
    if (Number(stored?.turns) !== turnCount) {
      throw new Error("The timeline update leaves a gap in the stored turns.");
    }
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

  // Rewind

  /**
   * Captures the session as it is now, before a user turn changes it. The point reserves a
   * rewind sequence so file changes recorded during the turn sort after it.
   */
  captureRewindPoint(sessionId: string): RewindPoint {
    return this.database.transaction(() => {
      const row = this.sessionRow(
        sessionId,
        "history_head, loop_enabled, runtime_state, rewind_next_sequence",
      );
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
          loopEnabled: row.loop_enabled === 1,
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

  private async loadFileContent(sessionId: string, hash: string): Promise<string> {
    const row = this.database.get(
      "SELECT content FROM file_contents WHERE session_id = ? AND hash = ?",
      sessionId,
      hash,
    );
    if (!row) {
      throw new Error(`Missing rewind file content: ${hash}`);
    }
    return row.content instanceof Uint8Array
      ? Buffer.from(row.content).toString("utf8")
      : readFile(this.blobPath(sessionId, hash), "utf8");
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
    const changes: StoredFileChange[] = [];
    for (const row of this.database.all(
      `SELECT sequence, record, before_hash, after_hash FROM rewind_file_changes
       WHERE session_id = ? AND sequence > ? ORDER BY sequence`,
      sessionId,
      sequence,
    )) {
      const record = JSON.parse(String(row.record)) as StoredFileChange;
      const beforeHash = optionalText(row.before_hash);
      const afterHash = optionalText(row.after_hash);
      changes.push({
        ...record,
        sequence: Number(row.sequence),
        before: {
          ...record.before,
          ...(beforeHash ? { content: await this.loadFileContent(sessionId, beforeHash) } : {}),
        },
        after: {
          ...record.after,
          ...(afterHash ? { content: await this.loadFileContent(sessionId, afterHash) } : {}),
        },
      });
    }
    return changes;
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
        `UPDATE sessions SET history_head = ?, loop_enabled = ?, runtime_state = ?, todos = ?,
           timeline_revision = timeline_revision + 1, timeline_updated_at = ?,
           timeline_presentation_sequence = presentation_sequence
         WHERE id = ?`,
        optionalNumber(checkpoint.history_head) ?? null,
        Number(state.loopEnabled),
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
    const unreferenced = `session_id = ?1 AND hash NOT IN (
      SELECT before_hash FROM rewind_file_changes WHERE session_id = ?1 AND before_hash IS NOT NULL
      UNION
      SELECT after_hash FROM rewind_file_changes WHERE session_id = ?1 AND after_hash IS NOT NULL
    )`;
    const blobs = this.database
      .all(`SELECT hash FROM file_contents WHERE ${unreferenced} AND content IS NULL`, sessionId)
      .map((row) => String(row.hash));
    this.database.run(`DELETE FROM file_contents WHERE ${unreferenced}`, sessionId);
    return blobs;
  }

  // Background tasks

  /** Inserts a task record; returns false when the ID is already taken. */
  insertBackgroundTask(sessionId: string, record: BackgroundTaskRecord): boolean {
    return (
      this.database.run(
        `INSERT INTO background_tasks (session_id, id, record) VALUES (?, ?, ?)
         ON CONFLICT (session_id, id) DO NOTHING`,
        sessionId,
        record.id,
        JSON.stringify(record),
      ).changes > 0
    );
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
  }

  deleteBackgroundTask(sessionId: string, taskId: string): void {
    this.database.run(
      "DELETE FROM background_tasks WHERE session_id = ? AND id = ?",
      sessionId,
      taskId,
    );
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
    return {
      session: this.requireSession(sessionId),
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
