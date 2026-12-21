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
  const hasTextFormat = formats.some((format) => format.startsWith("text/"));
  return {
    hasText: hasTextFormat && probe.readText().length > 0,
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
  const formats = probe.availableFormats();
  const hasImage = formats.some((format) => format.startsWith("image/"));
  const hasFile = formats.includes("text/uri-list");
  // For rich targets, an image or file already satisfies pasteability without copying
  // potentially large text payloads out of the OS pasteboard.
  const canPaste =
    state.pasteTarget === "rich" && (hasImage || hasFile)
      ? true
      : canPasteForTarget(state.pasteTarget, {
          hasText:
            formats.some((format) => format.startsWith("text/")) && probe.readText().length > 0,
          hasImage,
          hasFile,
        });
  if (state.canPaste === canPaste) {
    return state;
  }
  return { ...state, canPaste };
}
