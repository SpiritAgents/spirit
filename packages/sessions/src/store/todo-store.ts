import { randomUUID } from "node:crypto";

import type { HostTodoItem, HostTodoRecord, HostTodoStatus } from "@spiritagent/api/tools";

import { openSessionStore, type SessionStore } from "./session-store.js";

export const SESSION_TODO_MAX_ITEMS = 20;

function todoItems(records: readonly HostTodoRecord[]): HostTodoItem[] {
  return records.map(({ id, title, status }) => ({ id, title, status }));
}

function todoStatus(value: unknown): HostTodoStatus {
  return value === "completed" || value === "in_progress" ? value : "pending";
}

function normalizeTodoRecord(value: unknown): HostTodoRecord | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const record = value as Partial<HostTodoRecord>;
  if (typeof record.id !== "string" || !record.id.trim()) {
    return undefined;
  }
  if (typeof record.title !== "string" || !record.title.trim()) {
    return undefined;
  }
  const status = todoStatus(record.status);
  const createdAtUnixMs =
    typeof record.createdAtUnixMs === "number" ? record.createdAtUnixMs : Date.now();
  const updatedAtUnixMs =
    typeof record.updatedAtUnixMs === "number" ? record.updatedAtUnixMs : createdAtUnixMs;
  return {
    id: record.id.trim(),
    title: record.title.trim(),
    status,
    createdAtUnixMs,
    updatedAtUnixMs,
    ...(status === "completed"
      ? {
          completedAtUnixMs:
            typeof record.completedAtUnixMs === "number"
              ? record.completedAtUnixMs
              : updatedAtUnixMs,
        }
      : {}),
  };
}

/** The todo list of one session, kept on its session row. */
export class SessionTodoStore {
  constructor(
    private readonly store: SessionStore,
    private readonly sessionId: string,
  ) {}

  async list(options: { includeCompleted?: boolean } = {}): Promise<HostTodoRecord[]> {
    const includeCompleted = options.includeCompleted !== false;
    return this.store
      .readTodos(this.sessionId)
      .filter((record) => includeCompleted || record.status !== "completed")
      .sort((left, right) => left.createdAtUnixMs - right.createdAtUnixMs);
  }

  async listItems(options: { includeCompleted?: boolean } = {}): Promise<HostTodoItem[]> {
    return todoItems(await this.list(options));
  }

  /** Replaces the list with `items`, keeping the timestamps of todos that stay. */
  async write(items: HostTodoItem[]): Promise<HostTodoItem[]> {
    if (items.length > SESSION_TODO_MAX_ITEMS) {
      throw new Error(`Session TODO count cannot exceed ${SESSION_TODO_MAX_ITEMS} items.`);
    }
    const existingById = new Map(
      this.store.readTodos(this.sessionId).map((record) => [record.id, record]),
    );
    const seenIds = new Set<string>();
    const now = Date.now();
    const records = items.map((item): HostTodoRecord => {
      const title = item.title.trim();
      if (!title) {
        throw new Error("title must be a non-empty string.");
      }
      const id = item.id?.trim() || randomUUID().slice(0, 8);
      if (seenIds.has(id)) {
        throw new Error(`Duplicate session TODO id: ${id}`);
      }
      seenIds.add(id);
      const status = todoStatus(item.status);
      const previous = existingById.get(id);
      return {
        id,
        title,
        status,
        createdAtUnixMs: previous?.createdAtUnixMs ?? now,
        updatedAtUnixMs: now,
        ...(status === "completed"
          ? {
              completedAtUnixMs:
                previous?.status === "completed"
                  ? (previous.completedAtUnixMs ?? previous.updatedAtUnixMs)
                  : now,
            }
          : {}),
      };
    });
    this.store.writeTodos(this.sessionId, records);
    return todoItems(records);
  }

  async replaceAll(records: readonly unknown[]): Promise<HostTodoRecord[]> {
    const normalized = records.flatMap((record) => normalizeTodoRecord(record) ?? []);
    this.store.writeTodos(this.sessionId, normalized);
    return normalized;
  }
}

export function createSessionTodoStore(input: {
  spiritDataDir: string;
  sessionId: string;
}): SessionTodoStore {
  return new SessionTodoStore(openSessionStore(input.spiritDataDir), input.sessionId);
}
