import {
  canPasteForTarget,
  type ClipboardContentKinds,
  type EditCommandState,
} from "@spiritagent/api/desktop-bridge";

export type ClipboardProbe = {
  availableFormats(): string[];
  readText(): string;
};

export function readClipboardContentKindsFromProbe(probe: ClipboardProbe): ClipboardContentKinds {
  const formats = probe.availableFormats();
  return {
    hasText: probe.readText().length > 0,
    hasImage: formats.some((format) => format.startsWith("image/")),
    // Chromium normalizes OS file-copy flavors (NSFilenamesPboardType, CF_HDROP, …) to text/uri-list.
    hasFile: formats.includes("text/uri-list"),
  };
}

/**
 * Re-validates `canPaste` synchronously against the live OS clipboard so native menu
 * validation (`menu-will-show`) and window focus transitions (`browser-window-focus`)
 * do not race with async renderer IPC after the user copies content in another app.
 */
export function refreshEditCommandStatePasteability(
  state: EditCommandState,
  probe: ClipboardProbe,
): EditCommandState {
  if (state.pasteTarget === "none") {
    return state.canPaste ? { ...state, canPaste: false } : state;
  }
  const canPaste = canPasteForTarget(state.pasteTarget, readClipboardContentKindsFromProbe(probe));
  if (state.canPaste === canPaste) {
    return state;
  }
  return { ...state, canPaste };
}
