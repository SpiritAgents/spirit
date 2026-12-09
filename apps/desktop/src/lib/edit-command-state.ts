export type EditCommand = "undo" | "redo" | "cut" | "copy" | "paste" | "selectAll";

export type EditCommandState = {
  canUndo: boolean;
  canRedo: boolean;
  canCut: boolean;
  canCopy: boolean;
  canPaste: boolean;
  canSelectAll: boolean;
  canDictate: boolean;
};

export const DISABLED_EDIT_COMMAND_STATE: EditCommandState = {
  canUndo: false,
  canRedo: false,
  canCut: false,
  canCopy: false,
  canPaste: false,
  canSelectAll: false,
  canDictate: false,
};

export const EDIT_MENU_ITEM_IDS = {
  undo: "edit-undo",
  redo: "edit-redo",
  cut: "edit-cut",
  copy: "edit-copy",
  paste: "edit-paste",
  selectAll: "edit-select-all",
} as const;

function isBooleanFlag(value: unknown): value is boolean {
  return value === true || value === false;
}

export function parseEditCommandState(value: unknown): EditCommandState | null {
  if (!value || typeof value !== "object") {
    return null;
  }
  const record = value as Record<string, unknown>;
  if (
    !isBooleanFlag(record.canUndo) ||
    !isBooleanFlag(record.canRedo) ||
    !isBooleanFlag(record.canCut) ||
    !isBooleanFlag(record.canCopy) ||
    !isBooleanFlag(record.canPaste) ||
    !isBooleanFlag(record.canSelectAll) ||
    !isBooleanFlag(record.canDictate)
  ) {
    return null;
  }
  return {
    canUndo: record.canUndo,
    canRedo: record.canRedo,
    canCut: record.canCut,
    canCopy: record.canCopy,
    canPaste: record.canPaste,
    canSelectAll: record.canSelectAll,
    canDictate: record.canDictate,
  };
}
