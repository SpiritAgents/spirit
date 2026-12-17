import assert from "node:assert/strict";
import { test } from "vitest";

import {
  computeTodoWriteDelta,
  parseTodoItemsFromPayload,
  resolveTodoToolSnapshotTodos,
  resolveTodoWriteBeforeSnapshot,
} from "../../src/lib/todo-tool-display.ts";

test("parseTodoItemsFromPayload returns undefined for incomplete streaming json", () => {
  assert.equal(
    parseTodoItemsFromPayload('{"todos":[{"title":"Task 01","status":"completed"'),
    undefined,
  );
  assert.equal(parseTodoItemsFromPayload(""), undefined);
  assert.equal(parseTodoItemsFromPayload("not-json"), undefined);
});

test("parseTodoItemsFromPayload treats explicit empty todos as clear", () => {
  assert.deepEqual(parseTodoItemsFromPayload({ todos: [] }), []);
  assert.deepEqual(parseTodoItemsFromPayload('{"todos":[]}'), []);
});

test("computeTodoWriteDelta counts added completed and removed", () => {
  assert.deepEqual(
    computeTodoWriteDelta(
      [
        { title: "A", status: "pending" },
        { title: "B", status: "pending" },
      ],
      [
        { title: "A", status: "completed" },
        { title: "C", status: "pending" },
      ],
    ),
    { added: 1, completed: 1, removed: 1 },
  );
});

test("resolveTodoToolSnapshotTodos reads the call's own after-state payload", () => {
  const after = {
    todos: [
      { title: "Wire frames", status: "completed" },
      { title: "Audit surfaces", status: "in_progress" },
    ],
  };
  assert.deepEqual(
    resolveTodoToolSnapshotTodos({
      outputExcerpt: JSON.stringify(after),
      argsExcerpt: JSON.stringify({ todos: [{ title: "Stale", status: "pending" }] }),
    }),
    after.todos,
  );
  assert.deepEqual(resolveTodoToolSnapshotTodos({ argsExcerpt: JSON.stringify(after) }), [
    { title: "Wire frames", status: "completed" },
    { title: "Audit surfaces", status: "in_progress" },
  ]);
  assert.equal(
    resolveTodoToolSnapshotTodos({ argsExcerpt: '{"todos":[{"title":"Wire' }),
    undefined,
  );
  assert.equal(resolveTodoToolSnapshotTodos({}), undefined);
});

test("rewound calls use the frozen todo list when available", () => {
  const frozen = [{ title: "Frozen", status: "pending" }];
  const live = [{ title: "Live", status: "completed" }];
  assert.deepEqual(resolveTodoWriteBeforeSnapshot(frozen, live), frozen);
  assert.deepEqual(resolveTodoWriteBeforeSnapshot([], live), live);
});
