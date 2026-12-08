import assert from "node:assert/strict";
import { test } from "vitest";

import {
  computeTodoWriteDelta,
  parseTodoItemsFromPayload,
  resolveTodoToolSnapshotTodos,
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
  // Completed card: the execution output wins.
  assert.deepEqual(
    resolveTodoToolSnapshotTodos({
      outputExcerpt: JSON.stringify(after),
      argsExcerpt: JSON.stringify({ todos: [{ title: "Stale", status: "pending" }] }),
    }),
    after.todos,
  );
  // Running card: argsExcerpt carries the request state.
  assert.deepEqual(resolveTodoToolSnapshotTodos({ argsExcerpt: JSON.stringify(after) }), [
    { title: "Wire frames", status: "completed" },
    { title: "Audit surfaces", status: "in_progress" },
  ]);
  // Unparseable argsExcerpt does not parse: no list, the raw detail view stays.
  assert.equal(
    resolveTodoToolSnapshotTodos({ argsExcerpt: '{"todos":[{"title":"Wire' }),
    undefined,
  );
  assert.equal(resolveTodoToolSnapshotTodos({}), undefined);
});
