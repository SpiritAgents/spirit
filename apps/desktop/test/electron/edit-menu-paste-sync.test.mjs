import assert from "node:assert/strict";
import { test } from "vitest";

import {
  DISABLED_EDIT_COMMAND_STATE,
  parseEditCommandState,
} from "@spiritagent/api/desktop-bridge";
import {
  readClipboardContentKindsFromProbe,
  refreshEditCommandStatePasteability,
} from "../../electron/edit-menu-paste-sync.ts";

function createClipboardProbe({ formats = [], text = "" } = {}) {
  let reads = 0;
  return {
    get reads() {
      return reads;
    },
    probe: {
      availableFormats() {
        reads += 1;
        return formats;
      },
      readText() {
        return text;
      },
    },
  };
}

test("refreshEditCommandStatePasteability skips clipboard reads when pasteTarget is none", () => {
  const { probe, reads } = createClipboardProbe({ formats: ["text/plain"], text: "hello" });
  assert.equal(reads, 0);

  const unchanged = refreshEditCommandStatePasteability(DISABLED_EDIT_COMMAND_STATE, probe);
  assert.equal(unchanged, DISABLED_EDIT_COMMAND_STATE);
  assert.equal(unchanged.canPaste, false);

  const corrected = refreshEditCommandStatePasteability(
    { ...DISABLED_EDIT_COMMAND_STATE, canPaste: true, pasteTarget: "none" },
    probe,
  );
  assert.equal(corrected.canPaste, false);
});

test("refreshEditCommandStatePasteability validates text-only targets synchronously", () => {
  const baseTextTarget = {
    ...DISABLED_EDIT_COMMAND_STATE,
    canSelectAll: true,
    canDictate: true,
    canPaste: false,
    pasteTarget: "text",
  };

  // Text copied in another app enables Paste synchronously.
  const withText = refreshEditCommandStatePasteability(
    baseTextTarget,
    createClipboardProbe({ formats: ["text/plain"], text: "copied externally" }).probe,
  );
  assert.equal(withText.canPaste, true);

  // Image-only or file-only clipboards stay disabled for text-only targets (Monaco/native/terminal).
  const withImageOnly = refreshEditCommandStatePasteability(
    { ...baseTextTarget, canPaste: true },
    createClipboardProbe({ formats: ["image/png"], text: "" }).probe,
  );
  assert.equal(withImageOnly.canPaste, false);

  const withFileOnly = refreshEditCommandStatePasteability(
    { ...baseTextTarget, canPaste: true },
    createClipboardProbe({ formats: ["text/uri-list"], text: "" }).probe,
  );
  assert.equal(withFileOnly.canPaste, false);
});

test("refreshEditCommandStatePasteability enables rich targets for text, image, or file clipboards", () => {
  const baseRichTarget = {
    ...DISABLED_EDIT_COMMAND_STATE,
    canSelectAll: true,
    canDictate: true,
    canPaste: false,
    pasteTarget: "rich",
  };

  assert.equal(
    refreshEditCommandStatePasteability(
      baseRichTarget,
      createClipboardProbe({ formats: ["text/plain"], text: "hello" }).probe,
    ).canPaste,
    true,
  );
  assert.equal(
    refreshEditCommandStatePasteability(
      baseRichTarget,
      createClipboardProbe({ formats: ["image/png"], text: "" }).probe,
    ).canPaste,
    true,
  );
  assert.equal(
    refreshEditCommandStatePasteability(
      baseRichTarget,
      createClipboardProbe({ formats: ["text/uri-list"], text: "" }).probe,
    ).canPaste,
    true,
  );
  assert.equal(
    refreshEditCommandStatePasteability(
      { ...baseRichTarget, canPaste: true },
      createClipboardProbe({ formats: [], text: "" }).probe,
    ).canPaste,
    false,
  );
});

test("readClipboardContentKindsFromProbe and parseEditCommandState validate shapes", () => {
  assert.deepEqual(
    readClipboardContentKindsFromProbe(
      createClipboardProbe({ formats: ["image/png", "text/uri-list"], text: "notes" }).probe,
    ),
    { hasText: true, hasImage: true, hasFile: true },
  );

  assert.equal(
    parseEditCommandState({
      canUndo: false,
      canRedo: false,
      canCut: false,
      canCopy: false,
      canPaste: true,
      canSelectAll: true,
      canDictate: true,
    }),
    null,
  );
  assert.equal(
    parseEditCommandState({
      ...DISABLED_EDIT_COMMAND_STATE,
      pasteTarget: "invalid",
    }),
    null,
  );
  assert.deepEqual(
    parseEditCommandState({
      ...DISABLED_EDIT_COMMAND_STATE,
      canPaste: true,
      pasteTarget: "rich",
    }),
    {
      ...DISABLED_EDIT_COMMAND_STATE,
      canPaste: true,
      pasteTarget: "rich",
    },
  );
});
