import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";

/**
 * Forward-only schema migrations. A migration at index `n` moves the database from
 * `PRAGMA user_version = n` to `n + 1`; append new entries and never edit shipped ones.
 */
const MIGRATIONS: readonly string[] = [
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
    model_ref TEXT,
    approval_level TEXT,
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
  `
  CREATE INDEX IF NOT EXISTS sessions_initialized_updated
    ON sessions (initialized, updated_at DESC, id);
  CREATE INDEX IF NOT EXISTS sessions_initialized_workspace_updated
    ON sessions (initialized, workspace_root, updated_at DESC, id);
  CREATE INDEX IF NOT EXISTS rewind_checkpoints_session_sequence
    ON rewind_checkpoints (session_id, sequence);
  DELETE FROM rewind_checkpoints
  WHERE EXISTS (
    SELECT 1 FROM rewind_checkpoints AS newer
    WHERE newer.session_id = rewind_checkpoints.session_id
      AND newer.message_id = rewind_checkpoints.message_id
      AND (
        newer.sequence > rewind_checkpoints.sequence
        OR (newer.sequence = rewind_checkpoints.sequence AND newer.id > rewind_checkpoints.id)
      )
  );
  CREATE UNIQUE INDEX IF NOT EXISTS rewind_checkpoints_session_message
    ON rewind_checkpoints (session_id, message_id);
  CREATE INDEX IF NOT EXISTS rewind_file_changes_session_sequence
    ON rewind_file_changes (session_id, sequence);
  `,
  `
  CREATE TABLE session_fork_points (
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    sequence INTEGER NOT NULL,
    answer_hash TEXT NOT NULL,
    history_head INTEGER NOT NULL,
    state TEXT NOT NULL,
    PRIMARY KEY (session_id, sequence)
  ) STRICT, WITHOUT ROWID;

  CREATE TABLE composer_prediction_sources (
    session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
    source_turn_id TEXT NOT NULL,
    ended_at INTEGER NOT NULL,
    suggestion TEXT,
    resolved INTEGER NOT NULL DEFAULT 0 CHECK (resolved IN (0, 1) AND (resolved = 1 OR suggestion IS NULL))
  ) STRICT;
  `,
  `
  CREATE TABLE session_usage (
    id INTEGER PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    started_at INTEGER NOT NULL,
    harness TEXT NOT NULL,
    provider_id TEXT NOT NULL,
    instance_id TEXT NOT NULL,
    model TEXT NOT NULL,
    purpose TEXT NOT NULL,
    effort TEXT,
    service_tier TEXT,
    input_tokens INTEGER NOT NULL,
    output_tokens INTEGER NOT NULL,
    reasoning_tokens INTEGER,
    cache_read_tokens INTEGER,
    cache_write_tokens INTEGER
  ) STRICT;
  CREATE INDEX session_usage_by_session ON session_usage (session_id, started_at);
  `,
  `
  CREATE TABLE session_media (
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    PRIMARY KEY (session_id, path)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX session_media_path ON session_media (path);

  -- Forks and pinned child histories copy rows directly. Retain their snapshots
  -- through compaction and rewind until the last owning session is deleted.
  CREATE TRIGGER retain_history_media AFTER INSERT ON history_entries
  WHEN instr(NEW.payload, '"path":') > 0
  BEGIN
    INSERT OR IGNORE INTO session_media (session_id, path)
    SELECT NEW.session_id, part.value ->> '$.path'
    FROM json_each(NEW.payload, '$.content') AS part
    WHERE part.value ->> '$.type' IN ('image', 'video', 'audio', 'document')
      AND EXISTS (SELECT 1 FROM session_media WHERE path = part.value ->> '$.path');
  END;

  -- Compaction may have removed a forked tool card's media from the model chain.
  CREATE TRIGGER retain_timeline_media AFTER INSERT ON timeline_turns
  WHEN instr(NEW.payload, '"imagePaths":') > 0 OR instr(NEW.payload, '"videoPaths":') > 0
  BEGIN
    INSERT OR IGNORE INTO session_media (session_id, path)
    SELECT NEW.session_id, item.value
    FROM json_tree(NEW.payload, '$.segments') AS item
    WHERE item.type = 'text'
      AND (item.fullkey LIKE '%.tool.imagePaths[%]' OR item.fullkey LIKE '%.tool.videoPaths[%]')
      AND EXISTS (SELECT 1 FROM session_media WHERE path = item.value);
  END;
  `,
  `
  CREATE TABLE process_group_titles (
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    first_call_id TEXT NOT NULL,
    through_call_id TEXT NOT NULL,
    title TEXT NOT NULL,
    sequence INTEGER NOT NULL,
    PRIMARY KEY (session_id, sequence, first_call_id)
  ) STRICT, WITHOUT ROWID;
  `,
];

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
        this.database.exec(MIGRATIONS[version]!);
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

  iterate(sql: string, ...params: SqlValue[]): Iterable<SqlRow> {
    return this.statement(sql).iterate(...params);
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
