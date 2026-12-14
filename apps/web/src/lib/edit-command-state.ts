import {
  DISABLED_EDIT_COMMAND_STATE,
  EDIT_MENU_ITEM_IDS,
  canPasteForTarget,
  parseEditCommandState,
  type EditCommand,
  type EditCommandState,
  type EditPasteTarget,
} from "@spiritagent/api/desktop-bridge";

export {
  DISABLED_EDIT_COMMAND_STATE,
  EDIT_MENU_ITEM_IDS,
  canPasteForTarget,
  parseEditCommandState,
  type EditCommand,
  type EditCommandState,
  type EditPasteTarget,
};

export const EDIT_COMMANDS = ["undo", "redo", "cut", "copy", "paste", "selectAll"] as const;

export type EditCommandSourceKind =
  | "none"
  | "lexical"
  | "monaco"
  | "native"
  | "terminal"
  | "embedded"
  | "readonly";

export type EditCommandSource = {
  kind: EditCommandSourceKind;
  editable: boolean;
  canUndo: boolean;
  canRedo: boolean;
  hasSelection: boolean;
  clipboardHasText: boolean;
  clipboardHasImage: boolean;
  clipboardHasFile: boolean;
};

export type EditFocusProbe = {
  monacoFocused: boolean;
  composerFocused: boolean;
  nativeEditableFocused: boolean;
  terminalFocused: boolean;
  embeddedFocused: boolean;
  readonlyCopyableSelection: boolean;
};

export function editCommandStateKey(state: EditCommandState): string {
  return [
    state.canUndo ? "1" : "0",
    state.canRedo ? "1" : "0",
    state.canCut ? "1" : "0",
    state.canCopy ? "1" : "0",
    state.canPaste ? "1" : "0",
    state.canSelectAll ? "1" : "0",
    state.canDictate ? "1" : "0",
    state.pasteTarget,
  ].join(":");
}

/** Single-path focus classifier: first matching probe wins, no fallback stacking. */
export function classifyEditFocus(probe: EditFocusProbe): EditCommandSourceKind {
  if (probe.monacoFocused) {
    return "monaco";
  }
  if (probe.composerFocused) {
    return "lexical";
  }
  if (probe.nativeEditableFocused) {
    return "native";
  }
  if (probe.terminalFocused) {
    return "terminal";
  }
  if (probe.embeddedFocused) {
    return "embedded";
  }
  if (probe.readonlyCopyableSelection) {
    return "readonly";
  }
  return "none";
}

export function editCommandDisabled(state: EditCommandState, command: EditCommand): boolean {
  switch (command) {
    case "undo":
      return !state.canUndo;
    case "redo":
      return !state.canRedo;
    case "cut":
      return !state.canCut;
    case "copy":
      return !state.canCopy;
    case "paste":
      return !state.canPaste;
    case "selectAll":
      return !state.canSelectAll;
  }
}

export function deriveEditCommandState(source: EditCommandSource): EditCommandState {
  if (source.kind === "none") {
    return { ...DISABLED_EDIT_COMMAND_STATE };
  }

  if (source.kind === "embedded") {
    return {
      canUndo: true,
      canRedo: true,
      canCut: true,
      canCopy: true,
      canPaste: true,
      canSelectAll: true,
      canDictate: true,
      pasteTarget: "rich",
    };
  }

  if (source.kind === "readonly") {
    return {
      ...DISABLED_EDIT_COMMAND_STATE,
      canCopy: source.hasSelection,
      canSelectAll: true,
    };
  }

  if (source.kind === "terminal") {
    const pasteTarget: EditPasteTarget = source.editable ? "text" : "none";
    return {
      ...DISABLED_EDIT_COMMAND_STATE,
      canCopy: source.hasSelection,
      canPaste: canPasteForTarget(pasteTarget, {
        hasText: source.clipboardHasText,
        hasImage: source.clipboardHasImage,
        hasFile: source.clipboardHasFile,
      }),
      canSelectAll: true,
      canDictate: source.editable,
      pasteTarget,
    };
  }

  // The composer also accepts image/file clipboards (attached via its paste pipeline);
  // monaco, native inputs, and terminals insert text only.
  const pasteTarget: EditPasteTarget = !source.editable
    ? "none"
    : source.kind === "lexical"
      ? "rich"
      : "text";

  return {
    canUndo: source.editable && source.canUndo,
    canRedo: source.editable && source.canRedo,
    canCut: source.editable && source.hasSelection,
    canCopy: source.hasSelection,
    canPaste: canPasteForTarget(pasteTarget, {
      hasText: source.clipboardHasText,
      hasImage: source.clipboardHasImage,
      hasFile: source.clipboardHasFile,
    }),
    canSelectAll: true,
    canDictate: source.editable,
    pasteTarget,
  };
}
