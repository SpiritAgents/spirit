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
  let readTextCalls = 0;
  return {
    get reads() {
      return reads;
    },
    get readTextCalls() {
      return readTextCalls;
    },
    probe: {
      availableFormats() {
        reads += 1;
        return formats;
      },
      readText() {
        readTextCalls += 1;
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

test("non-text and image/file-satisfied rich clipboards skip clipboard.readText()", () => {
  const imageOnly = createClipboardProbe({ formats: ["image/png"], text: "ignored" });
  assert.deepEqual(readClipboardContentKindsFromProbe(imageOnly.probe), {
    hasText: false,
    hasImage: true,
    hasFile: false,
  });
  assert.equal(imageOnly.readTextCalls, 0);

  const emptyClip = createClipboardProbe({ formats: [], text: "" });
  assert.deepEqual(readClipboardContentKindsFromProbe(emptyClip.probe), {
    hasText: false,
    hasImage: false,
    hasFile: false,
  });
  assert.equal(emptyClip.readTextCalls, 0);

  const richWithImageAndText = createClipboardProbe({
    formats: ["image/png", "text/plain"],
    text: "huge-payload",
  });
  const updatedRich = refreshEditCommandStatePasteability(
    { ...DISABLED_EDIT_COMMAND_STATE, canPaste: false, pasteTarget: "rich" },
    richWithImageAndText.probe,
  );
  assert.equal(updatedRich.canPaste, true);
  assert.equal(richWithImageAndText.readTextCalls, 0);

  const textWithPlain = createClipboardProbe({ formats: ["text/plain"], text: "hello" });
  const updatedText = refreshEditCommandStatePasteability(
    { ...DISABLED_EDIT_COMMAND_STATE, canPaste: false, pasteTarget: "text" },
    textWithPlain.probe,
  );
  assert.equal(updatedText.canPaste, true);
  assert.equal(textWithPlain.readTextCalls, 1);
});
