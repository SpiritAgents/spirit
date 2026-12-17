import assert from "node:assert/strict";
import { test, vi } from "vitest";

vi.mock("electron", () => ({
  BrowserWindow: { fromWebContents: () => null },
  Menu: { buildFromTemplate: () => ({ popup: () => {} }) },
  clipboard: { writeText: () => {} },
}));

import {
  buildMainWindowContextMenuTemplate,
  buildWebViewContextMenuTemplate,
} from "../../electron/context-menu.ts";

const noopActions = {
  undo: () => {},
  redo: () => {},
  cut: () => {},
  copy: () => {},
  paste: () => {},
  selectAll: () => {},
};

const defaultFlags = {
  canUndo: false,
  canRedo: false,
  canCut: false,
  canCopy: false,
  canPaste: false,
  canSelectAll: true,
};

test("main window context menu returns empty template for non-editable empty selection", () => {
  const items = buildMainWindowContextMenuTemplate(
    { isEditable: false, selectionText: "   ", editFlags: defaultFlags },
    noopActions,
  );
  assert.deepEqual(items, []);
});

test("webview context menu rejects non-http link URLs and hides control items when display-only", () => {
  const items = buildWebViewContextMenuTemplate(
    {
      isEditable: false,
      selectionText: "",
      linkURL: "javascript:alert(1)",
      editFlags: defaultFlags,
    },
    {
      canControl: false,
      canGoBack: true,
      canGoForward: false,
      goBack: () => {},
      goForward: () => {},
      reload: () => {},
      copyLink: () => {},
      actions: noopActions,
    },
  );
  assert.deepEqual(items, []);
});
