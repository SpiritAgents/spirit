import assert from "node:assert/strict";
import { test } from "vitest";

import {
  classifyEditFocus,
  deriveEditCommandState,
  editCommandStateKey,
} from "../../src/lib/edit-command-state.ts";

const emptyProbe = {
  monacoFocused: false,
  composerFocused: false,
  nativeEditableFocused: false,
  terminalFocused: false,
  embeddedFocused: false,
  readonlyCopyableSelection: false,
};

const editableSource = {
  editable: true,
  canUndo: true,
  canRedo: true,
  hasSelection: true,
  clipboardHasText: true,
  clipboardHasImage: false,
  clipboardHasFile: false,
};

test("classifyEditFocus uses a single priority path", () => {
  assert.equal(classifyEditFocus(emptyProbe), "none");
  assert.equal(classifyEditFocus({ ...emptyProbe, monacoFocused: true }), "monaco");
  assert.equal(
    classifyEditFocus({
      ...emptyProbe,
      monacoFocused: true,
      composerFocused: true,
      nativeEditableFocused: true,
    }),
    "monaco",
  );
  assert.equal(classifyEditFocus({ ...emptyProbe, composerFocused: true }), "lexical");
  assert.equal(
    classifyEditFocus({
      ...emptyProbe,
      composerFocused: true,
      nativeEditableFocused: true,
      terminalFocused: true,
    }),
    "lexical",
  );
  assert.equal(classifyEditFocus({ ...emptyProbe, nativeEditableFocused: true }), "native");
  assert.equal(
    classifyEditFocus({
      ...emptyProbe,
      nativeEditableFocused: true,
      terminalFocused: true,
      readonlyCopyableSelection: true,
    }),
    "native",
  );
  assert.equal(classifyEditFocus({ ...emptyProbe, terminalFocused: true }), "terminal");
  assert.equal(
    classifyEditFocus({
      ...emptyProbe,
      terminalFocused: true,
      embeddedFocused: true,
      readonlyCopyableSelection: true,
    }),
    "terminal",
  );
  assert.equal(
    classifyEditFocus({
      ...emptyProbe,
      embeddedFocused: true,
      readonlyCopyableSelection: true,
    }),
    "embedded",
  );
  assert.equal(classifyEditFocus({ ...emptyProbe, readonlyCopyableSelection: true }), "readonly");
});

test("deriveEditCommandState keeps all edit commands enabled for embedded targets", () => {
  assert.deepEqual(
    deriveEditCommandState({
      kind: "embedded",
      editable: false,
      canUndo: false,
      canRedo: false,
      hasSelection: false,
      clipboardHasText: false,
      clipboardHasImage: false,
      clipboardHasFile: false,
    }),
    {
      canUndo: true,
      canRedo: true,
      canCut: true,
      canCopy: true,
      canPaste: true,
      canSelectAll: true,
      canDictate: true,
      pasteTarget: "rich",
    },
  );
});

test("deriveEditCommandState enables composer paste for image and file clipboards", () => {
  const base = {
    editable: true,
    canUndo: false,
    canRedo: false,
    hasSelection: false,
    clipboardHasText: false,
  };
  assert.equal(
    deriveEditCommandState({
      kind: "lexical",
      ...base,
      clipboardHasImage: true,
      clipboardHasFile: false,
    }).canPaste,
    true,
  );
  assert.equal(
    deriveEditCommandState({
      kind: "lexical",
      ...base,
      clipboardHasImage: false,
      clipboardHasFile: true,
    }).canPaste,
    true,
  );
  assert.equal(
    deriveEditCommandState({
      kind: "lexical",
      ...base,
      editable: false,
      clipboardHasImage: true,
      clipboardHasFile: true,
    }).canPaste,
    false,
  );
});

test("deriveEditCommandState keeps non-composer targets text-only for paste", () => {
  const base = {
    editable: true,
    canUndo: false,
    canRedo: false,
    hasSelection: false,
    clipboardHasText: false,
    clipboardHasImage: true,
    clipboardHasFile: true,
  };
  for (const kind of ["monaco", "native", "terminal"]) {
    assert.equal(deriveEditCommandState({ kind, ...base }).canPaste, false);
  }
});

test("deriveEditCommandState disables cut and paste when the target is read-only", () => {
  assert.deepEqual(
    deriveEditCommandState({
      kind: "monaco",
      editable: false,
      canUndo: true,
      canRedo: true,
      hasSelection: true,
      clipboardHasText: true,
      clipboardHasImage: false,
      clipboardHasFile: false,
    }),
    {
      canUndo: false,
      canRedo: false,
      canCut: false,
      canCopy: true,
      canPaste: false,
      canSelectAll: true,
      canDictate: false,
      pasteTarget: "none",
    },
  );
});

test("deriveEditCommandState treats readonly surfaces as copy-only", () => {
  assert.deepEqual(
    deriveEditCommandState({
      kind: "readonly",
      ...editableSource,
    }),
    {
      canUndo: false,
      canRedo: false,
      canCut: false,
      canCopy: true,
      canPaste: false,
      canSelectAll: true,
      canDictate: false,
      pasteTarget: "none",
    },
  );
  assert.deepEqual(
    deriveEditCommandState({
      kind: "readonly",
      editable: false,
      canUndo: false,
      canRedo: false,
      hasSelection: false,
      clipboardHasText: true,
      clipboardHasImage: false,
      clipboardHasFile: false,
    }),
    {
      canUndo: false,
      canRedo: false,
      canCut: false,
      canCopy: false,
      canPaste: false,
      canSelectAll: true,
      canDictate: false,
      pasteTarget: "none",
    },
  );
});

test("deriveEditCommandState treats terminals as copy and paste only", () => {
  assert.deepEqual(
    deriveEditCommandState({
      kind: "terminal",
      editable: true,
      canUndo: true,
      canRedo: true,
      hasSelection: true,
      clipboardHasText: true,
      clipboardHasImage: false,
      clipboardHasFile: false,
    }),
    {
      canUndo: false,
      canRedo: false,
      canCut: false,
      canCopy: true,
      canPaste: true,
      canSelectAll: true,
      canDictate: true,
      pasteTarget: "text",
    },
  );
  assert.deepEqual(
    deriveEditCommandState({
      kind: "terminal",
      editable: true,
      canUndo: false,
      canRedo: false,
      hasSelection: false,
      clipboardHasText: false,
      clipboardHasImage: false,
      clipboardHasFile: false,
    }),
    {
      canUndo: false,
      canRedo: false,
      canCut: false,
      canCopy: false,
      canPaste: false,
      canSelectAll: true,
      canDictate: true,
      pasteTarget: "text",
    },
  );
});

test("editCommandStateKey distinguishes pasteTarget even when clipboard is empty", () => {
  const emptyBase = {
    editable: true,
    canUndo: false,
    canRedo: false,
    hasSelection: false,
    clipboardHasText: false,
    clipboardHasImage: false,
    clipboardHasFile: false,
  };
  const monacoState = deriveEditCommandState({ kind: "monaco", ...emptyBase });
  const composerState = deriveEditCommandState({ kind: "lexical", ...emptyBase });
  assert.equal(monacoState.pasteTarget, "text");
  assert.equal(composerState.pasteTarget, "rich");
  assert.notEqual(editCommandStateKey(monacoState), editCommandStateKey(composerState));
});
