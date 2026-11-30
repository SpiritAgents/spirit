import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";

import { NodeHostToolService } from "@spiritagent/tools";

import { SessionStore } from "./session-store.js";
import { SessionTodoStore } from "./todo-store.js";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function fixture(): Promise<{ dataDir: string; store: SessionStore; sessionId: string }> {
  const dataDir = await mkdtemp(path.join(tmpdir(), "session-todos-"));
  const store = new SessionStore(dataDir);
  cleanups.push(() => rm(dataDir, { recursive: true, force: true }));
  cleanups.push(() => store.close());
  const sessionId = randomUUID();
  store.createSession({ id: sessionId, workspaceRoot: dataDir });
  return { dataDir, store, sessionId };
}

function toolService(dataDir: string, store: SessionStore, sessionId: string) {
  return new NodeHostToolService(
    { workspaceRoot: dataDir, spiritDataDir: dataDir },
    {
      stores: { createTodoStore: (scope) => new SessionTodoStore(store, scope.sessionKey) },
      todoScope: { sessionKey: sessionId },
    },
  );
}

type TodoResult = { todos: Array<{ id: string; title: string; status: string }> };

it("serves the todo tools from the session row", async () => {
  const { dataDir, store, sessionId } = await fixture();
  const service = toolService(dataDir, store, sessionId);

  const written = JSON.parse(
    (await service.execute({
      name: "todo_write",
      todos: [
        { title: "First", status: "pending" },
        { title: "Second", status: "in_progress" },
      ],
    })) as string,
  ) as TodoResult;
  expect(written.todos.map((todo) => todo.title)).toEqual(["First", "Second"]);
  expect(written.todos[0]!.id).toMatch(/^[0-9a-f]{8}$/u);

  const replaced = JSON.parse(
    (await service.execute({
      name: "todo_write",
      todos: [
        { id: written.todos[0]!.id, title: "First renamed", status: "completed" },
        { id: "agent-id", title: "Third", status: "pending" },
      ],
    })) as string,
  ) as TodoResult;
  expect(replaced.todos.map((todo) => todo.id)).toEqual([written.todos[0]!.id, "agent-id"]);

  const open = JSON.parse(
    (await service.execute({ name: "todo_list", include_completed: false })) as string,
  ) as TodoResult;
  expect(open.todos.map((todo) => todo.title)).toEqual(["Third"]);

  const stored = store.readTodos(sessionId);
  expect(stored.map((todo) => todo.title)).toEqual(["First renamed", "Third"]);
  expect(stored[0]!.completedAtUnixMs).toBeTypeOf("number");
});

it("keeps todos per session and across a reopened database", async () => {
  const { dataDir, store, sessionId } = await fixture();
  const other = randomUUID();
  store.createSession({ id: other, workspaceRoot: dataDir });
  await new SessionTodoStore(store, sessionId).write([{ title: "Mine", status: "pending" }]);
  await new SessionTodoStore(store, other).write([{ title: "Theirs", status: "pending" }]);

  const reopened = new SessionStore(dataDir);
  cleanups.push(() => reopened.close());
  expect(
    (await new SessionTodoStore(reopened, sessionId).listItems()).map((todo) => todo.title),
  ).toEqual(["Mine"]);
  expect(
    (await new SessionTodoStore(reopened, other).listItems()).map((todo) => todo.title),
  ).toEqual(["Theirs"]);
});

it("rejects invalid writes and drops malformed records on replace", async () => {
  const { store, sessionId } = await fixture();
  const todos = new SessionTodoStore(store, sessionId);
  await expect(
    todos.write([
      { id: "same", title: "A", status: "pending" },
      { id: "same", title: "B", status: "pending" },
    ]),
  ).rejects.toThrow(/Duplicate session TODO id/u);
  await expect(
    todos.write(
      Array.from({ length: 21 }, (_, index) => ({
        title: `T${index}`,
        status: "pending" as const,
      })),
    ),
  ).rejects.toThrow(/cannot exceed 20/u);

  const replaced = await todos.replaceAll([
    { id: "kept", title: " Kept ", status: "completed", createdAtUnixMs: 1, updatedAtUnixMs: 2 },
    { id: "", title: "No id" },
    "not a record",
  ]);
  expect(replaced).toEqual([
    {
      id: "kept",
      title: "Kept",
      status: "completed",
      createdAtUnixMs: 1,
      updatedAtUnixMs: 2,
      completedAtUnixMs: 2,
    },
  ]);
  await todos.replaceAll([]);
  expect(store.readTodos(sessionId)).toEqual([]);
});

it("restores the todos of a rewind checkpoint", async () => {
  const { store, sessionId } = await fixture();
  const todos = new SessionTodoStore(store, sessionId);
  await todos.write([{ id: "before", title: "Before the turn", status: "pending" }]);
  const checkpoint = store.saveRewindCheckpoint(sessionId, {
    point: store.captureRewindPoint(sessionId),
    messageId: 1,
    messageIndex: 0,
    timelineTurns: 0,
  });
  await todos.write([{ id: "after", title: "Written by the turn", status: "pending" }]);

  const restored = await store.rewindToCheckpoint(sessionId, checkpoint.id);

  expect(restored.todos.map((todo) => todo.id)).toEqual(["before"]);
  expect((await todos.listItems()).map((todo) => todo.id)).toEqual(["before"]);
});
