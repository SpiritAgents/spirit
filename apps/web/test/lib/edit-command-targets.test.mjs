/** @vitest-environment jsdom */

import assert from "node:assert/strict";
import { afterEach, test } from "vitest";

import {
  clearPinnedEditCommandTarget,
  dispatchEditCommand,
  queryFocusedEditCommandState,
  registerEditCommandTarget,
  resetEditCommandTargetsForTests,
  resolveFocusedEditTarget,
} from "../../src/lib/edit-command-targets.ts";

afterEach(() => {
  resetEditCommandTargetsForTests();
  document.body.replaceChildren();
});

test("resolveFocusedEditTarget prefers a focused monaco adapter", () => {
  const root = document.createElement("div");
  root.className = "monaco-editor";
  const textarea = document.createElement("textarea");
  root.append(textarea);
  document.body.append(root);
  textarea.focus();

  let dispatched = "";
  registerEditCommandTarget({
    kind: "monaco",
    root,
    hasTextFocus: () => true,
    query: () => ({
      editable: true,
      canUndo: true,
      canRedo: false,
      hasSelection: true,
    }),
    dispatch: (command) => {
      dispatched = command;
    },
  });

  const target = resolveFocusedEditTarget(document.activeElement, window.getSelection());
  assert.equal(target.kind, "monaco");
  assert.deepEqual(queryFocusedEditCommandState({ clipboardHasText: true }), {
    canUndo: true,
    canRedo: false,
    canCut: true,
    canCopy: true,
    canPaste: true,
    canSelectAll: true,
    canDictate: true,
    pasteTarget: "text",
  });
  assert.equal(dispatchEditCommand("undo"), true);
  assert.equal(dispatched, "undo");
});

test("resolveFocusedEditTarget routes composer contenteditable to a lexical adapter", () => {
  const surface = document.createElement("div");
  surface.dataset.spiritSurface = "composer-surface";
  const editable = document.createElement("div");
  editable.contentEditable = "true";
  surface.append(editable);
  document.body.append(surface);

  registerEditCommandTarget({
    kind: "lexical",
    root: surface,
    query: () => ({
      editable: true,
      canUndo: false,
      canRedo: true,
      hasSelection: false,
    }),
    dispatch: () => {},
  });

  assert.equal(resolveFocusedEditTarget(editable, window.getSelection()).kind, "lexical");
  assert.deepEqual(
    queryFocusedEditCommandState({ clipboardHasText: false, activeElement: editable }),
    {
      canUndo: false,
      canRedo: true,
      canCut: false,
      canCopy: false,
      canPaste: false,
      canSelectAll: true,
      canDictate: true,
      pasteTarget: "rich",
    },
  );
  assert.equal(
    queryFocusedEditCommandState({ clipboardHasImage: true, activeElement: editable }).canPaste,
    true,
  );
  assert.equal(
    queryFocusedEditCommandState({ clipboardHasFile: true, activeElement: editable }).canPaste,
    true,
  );
});

test("dispatchEditCommand uses the last focused adapter after the menu steals focus", () => {
  const root = document.createElement("div");
  root.className = "monaco-editor";
  const textarea = document.createElement("textarea");
  root.append(textarea);
  document.body.append(root);
  textarea.focus();

  let dispatched = "";
  registerEditCommandTarget({
    kind: "monaco",
    root,
    hasTextFocus: () => document.activeElement === textarea,
    query: () => ({
      editable: true,
      canUndo: true,
      canRedo: false,
      hasSelection: true,
    }),
    dispatch: (command) => {
      dispatched = command;
    },
  });

  queryFocusedEditCommandState({ clipboardHasText: true });
  const decoy = document.createElement("button");
  document.body.append(decoy);
  decoy.focus();

  assert.equal(
    resolveFocusedEditTarget(document.activeElement, window.getSelection()).kind,
    "none",
  );
  assert.equal(dispatchEditCommand("copy"), true);
  assert.equal(dispatched, "copy");
});

test("resolveFocusedEditTarget treats a focused textual input as native", () => {
  const input = document.createElement("input");
  input.type = "text";
  document.body.append(input);
  input.focus();
  input.value = "hello";
  input.setSelectionRange(0, 5);

  assert.equal(
    resolveFocusedEditTarget(document.activeElement, window.getSelection()).kind,
    "native",
  );
  const state = queryFocusedEditCommandState({ clipboardHasText: true });
  assert.equal(state.canCopy, true);
  assert.equal(state.canCut, true);
  assert.equal(state.canPaste, true);
  assert.equal(state.canSelectAll, true);
  assert.equal(state.canDictate, true);
  assert.equal(state.canUndo, true);
  assert.equal(state.canRedo, true);
});

test("resolveFocusedEditTarget routes a focused shell-tool xterm to its terminal adapter", () => {
  const root = document.createElement("div");
  root.className = "shell-tool-xterm";
  const textarea = document.createElement("textarea");
  root.append(textarea);
  document.body.append(root);
  textarea.focus();

  let dispatched = "";
  registerEditCommandTarget({
    kind: "terminal",
    root,
    query: () => ({
      editable: false,
      canUndo: false,
      canRedo: false,
      hasSelection: true,
    }),
    dispatch: (command) => {
      dispatched = command;
    },
  });

  assert.equal(
    resolveFocusedEditTarget(document.activeElement, window.getSelection()).kind,
    "terminal",
  );
  assert.deepEqual(queryFocusedEditCommandState({ clipboardHasText: true }), {
    canUndo: false,
    canRedo: false,
    canCut: false,
    canCopy: true,
    canPaste: false,
    canSelectAll: true,
    canDictate: false,
    pasteTarget: "none",
  });
  assert.equal(dispatchEditCommand("copy"), true);
  assert.equal(dispatched, "copy");
});

test("focusing an iframe or webview resolves embedded state and clears pinned host target", () => {
  const surface = document.createElement("div");
  surface.dataset.spiritSurface = "composer-surface";
  const editable = document.createElement("div");
  editable.contentEditable = "true";
  editable.tabIndex = 0;
  surface.append(editable);

  const iframe = document.createElement("iframe");
  iframe.tabIndex = 0;
  const webview = document.createElement("webview");
  webview.tabIndex = 0;
  document.body.append(surface, iframe, webview);

  const dispatched = [];
  registerEditCommandTarget({
    kind: "lexical",
    root: surface,
    query: () => ({
      editable: true,
      canUndo: true,
      canRedo: false,
      hasSelection: true,
    }),
    dispatch: (command) => {
      dispatched.push(command);
    },
  });

  // Pin the composer first.
  editable.focus();
  queryFocusedEditCommandState({ clipboardHasText: true });

  // Focus moves into an extension/MCP iframe.
  iframe.focus();
  assert.equal(
    resolveFocusedEditTarget(document.activeElement, window.getSelection()).kind,
    "embedded",
  );
  assert.deepEqual(queryFocusedEditCommandState({ clipboardHasText: false }), {
    canUndo: true,
    canRedo: true,
    canCut: true,
    canCopy: true,
    canPaste: true,
    canSelectAll: true,
    canDictate: true,
    pasteTarget: "rich",
  });
  assert.equal(dispatchEditCommand("paste"), false);
  assert.deepEqual(dispatched, []);

  // Even after focus leaves to an unrelated non-editable element, the stale composer stays cleared.
  const decoy = document.createElement("button");
  document.body.append(decoy);
  decoy.focus();
  assert.equal(dispatchEditCommand("undo"), false);
  assert.deepEqual(dispatched, []);

  // Re-pin composer, then move focus into a <webview>.
  editable.focus();
  queryFocusedEditCommandState({ clipboardHasText: true });
  webview.focus();
  assert.equal(
    resolveFocusedEditTarget(document.activeElement, window.getSelection()).kind,
    "embedded",
  );
  assert.equal(dispatchEditCommand("cut"), false);
  assert.deepEqual(dispatched, []);

  // Re-pin composer, then simulate window blur clearing pinned target (e.g. DevTools focus).
  editable.focus();
  queryFocusedEditCommandState({ clipboardHasText: true });
  decoy.focus();
  clearPinnedEditCommandTarget();
  assert.equal(dispatchEditCommand("paste"), false);
  assert.deepEqual(dispatched, []);
});
