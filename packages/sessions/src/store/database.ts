import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";

type DatabaseMigration = string | ((database: DatabaseSync) => void);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isProducerScopedProviderState(value: unknown): boolean {
  if (!isPlainRecord(value)) {
    return false;
  }
  const producer = value["producer"];
  const data = value["data"];
  if (!isPlainRecord(producer) || !isPlainRecord(data)) {
    return false;
  }
  return (
    typeof producer["instanceId"] === "string" &&
    producer["instanceId"].length > 0 &&
    typeof producer["model"] === "string" &&
    producer["model"].length > 0
  );
}

function hashHistoryPayload(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("base64url").slice(0, 22);
}

/**
 * Migration v1 -> v2: strips legacy untagged `providerState` fields from stored
 * `history_entries.payload` JSON while preserving producer-scoped envelopes
 * (`{ producer: { instanceId, model }, data }`).
 */
function migrateHistoryProviderStateV1ToV2(database: DatabaseSync): void {
  const rows = database.prepare("SELECT id, payload FROM history_entries").all() as Array<{
    id: number;
    payload: string;
  }>;
  const update = database.prepare("UPDATE history_entries SET hash = ?, payload = ? WHERE id = ?");

  for (const row of rows) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(row.payload);
    } catch {
      continue;
    }
    if (!isPlainRecord(parsed) || !("providerState" in parsed)) {
      continue;
    }
    if (isProducerScopedProviderState(parsed["providerState"])) {
      continue;
    }
    delete parsed["providerState"];
    const nextPayload = JSON.stringify(parsed);
    update.run(hashHistoryPayload(nextPayload), nextPayload, row.id);
  }
}

/**
 * Forward-only schema migrations. A migration at index `n` moves the database from
 * `PRAGMA user_version = n` to `n + 1`; append new entries and never edit shipped ones.
 */
const MIGRATIONS: readonly DatabaseMigration[] = [
  `
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    workspace_root TEXT NOT NULL,
    title TEXT,
    title_source TEXT,
    git_branch TEXT,
    work_location TEXT,
    worktree_path TEXT,
    worktree_branch TEXT,
    agent_mode TEXT NOT NULL,
    model_ref TEXT,
    approval_level TEXT,
    loop_enabled INTEGER NOT NULL DEFAULT 0,
    active_plan_path TEXT,
    pinned_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    origin TEXT,
    initialized INTEGER NOT NULL DEFAULT 0,
    history_head INTEGER,
    runtime_state TEXT,
    client_state TEXT,
    todos TEXT,
    presentation_sequence INTEGER NOT NULL DEFAULT 0,
    timeline_revision INTEGER NOT NULL DEFAULT 0,
    timeline_presentation_sequence INTEGER NOT NULL DEFAULT 0,
    timeline_updated_at INTEGER,
    rewind_next_sequence INTEGER NOT NULL DEFAULT 1
  ) STRICT;
  CREATE INDEX sessions_listing ON sessions (initialized, kind, updated_at DESC);

  CREATE TABLE history_entries (
    id INTEGER PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
    parent_id INTEGER,
    hash TEXT NOT NULL,
    payload TEXT NOT NULL
  ) STRICT;
  CREATE INDEX history_entries_session ON history_entries (session_id);

  CREATE TABLE subagent_sessions (
    session_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
    subagent_session_id TEXT NOT NULL,
    position INTEGER NOT NULL,
    state TEXT NOT NULL,
    history_head INTEGER,
    PRIMARY KEY (session_id, subagent_session_id)
  ) STRICT, WITHOUT ROWID;

  CREATE TABLE timeline_turns (
    session_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
    scope TEXT NOT NULL,
    position INTEGER NOT NULL,
    hash TEXT NOT NULL,
    payload TEXT NOT NULL,
    PRIMARY KEY (session_id, scope, position)
  ) STRICT, WITHOUT ROWID;

  CREATE TABLE presentation_events (
    session_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
    sequence INTEGER NOT NULL,
    payload TEXT NOT NULL,
    PRIMARY KEY (session_id, sequence)
  ) STRICT, WITHOUT ROWID;

  CREATE TABLE rewind_checkpoints (
    session_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    sequence INTEGER NOT NULL,
    message_id INTEGER NOT NULL,
    message_index INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    history_head INTEGER,
    timeline_turns INTEGER NOT NULL,
    state TEXT NOT NULL,
    PRIMARY KEY (session_id, id)
  ) STRICT, WITHOUT ROWID;

  CREATE TABLE rewind_file_changes (
    session_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    sequence INTEGER NOT NULL,
    record TEXT NOT NULL,
    before_hash TEXT,
    after_hash TEXT,
    PRIMARY KEY (session_id, id)
  ) STRICT, WITHOUT ROWID;

  CREATE TABLE file_contents (
    session_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
    hash TEXT NOT NULL,
    size INTEGER NOT NULL,
    content BLOB,
    PRIMARY KEY (session_id, hash)
  ) STRICT, WITHOUT ROWID;

  CREATE TABLE background_tasks (
    session_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    record TEXT NOT NULL,
    PRIMARY KEY (session_id, id)
  ) STRICT, WITHOUT ROWID;

  CREATE TABLE session_leases (
    session_id TEXT PRIMARY KEY,
    token TEXT NOT NULL,
    owner_id TEXT NOT NULL,
    owner_pid INTEGER NOT NULL
  ) STRICT, WITHOUT ROWID;
  `,
  migrateHistoryProviderStateV1ToV2,
];

export const SESSIONS_SCHEMA_VERSION = MIGRATIONS.length;

export type SqlValue = string | number | bigint | null | Uint8Array;
export type SqlRow = Record<string, SqlValue>;

/** A SQLite connection with cached statements and a re-entrant write transaction. */
export class SessionDatabase {
  private readonly database: DatabaseSync;
  private readonly statements = new Map<string, StatementSync>();

  constructor(readonly filePath: string) {
    mkdirSync(path.dirname(filePath), { recursive: true });
    this.database = new DatabaseSync(filePath);
    this.database.exec("PRAGMA busy_timeout = 5000");
    this.database.exec("PRAGMA journal_mode = WAL");
    this.database.exec("PRAGMA synchronous = NORMAL");
    this.database.exec("PRAGMA foreign_keys = ON");
    this.migrate();
  }

  private migrate(): void {
    for (;;) {
      // The version is re-read under the write lock: another process may be migrating too.
      const migrated = this.transaction(() => {
        const version = Number(this.database.prepare("PRAGMA user_version").get()?.user_version);
        if (version > MIGRATIONS.length) {
          throw new Error(
            `The session database was written by a newer version (schema ${version}, supported ${MIGRATIONS.length}).`,
          );
        }
        if (version === MIGRATIONS.length) {
          return true;
        }
        const migration = MIGRATIONS[version]!;
        if (typeof migration === "string") {
          this.database.exec(migration);
        } else {
          migration(this.database);
        }
        this.database.exec(`PRAGMA user_version = ${version + 1}`);
        return false;
      });
      if (migrated) {
        return;
      }
    }
  }

  private statement(sql: string): StatementSync {
    let statement = this.statements.get(sql);
    if (!statement) {
      statement = this.database.prepare(sql);
      this.statements.set(sql, statement);
    }
    return statement;
  }

  run(sql: string, ...params: SqlValue[]): { changes: number; lastInsertRowid: number } {
    const result = this.statement(sql).run(...params);
    return { changes: Number(result.changes), lastInsertRowid: Number(result.lastInsertRowid) };
  }

  get(sql: string, ...params: SqlValue[]): SqlRow | undefined {
    return this.statement(sql).get(...params) as SqlRow | undefined;
  }

  all(sql: string, ...params: SqlValue[]): SqlRow[] {
    return this.statement(sql).all(...params) as SqlRow[];
  }

  /** Runs `work` in one write transaction; a nested call joins the outer transaction. */
  transaction<T>(work: () => T): T {
    if (this.database.isTransaction) {
      return work();
    }
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.database.exec("COMMIT");
      return result;
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  close(): void {
    this.statements.clear();
    if (this.database.isOpen) {
      this.database.close();
    }
  }
}
