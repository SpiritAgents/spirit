import type { EditCommand, EditCommandState } from "@spiritagent/api/desktop-bridge";

export type NativeEditWebContents = {
  id: number;
  isDestroyed(): boolean;
  focusedFrame?: { parent: unknown | null } | null;
  undo(): void;
  redo(): void;
  cut(): void;
  copy(): void;
  paste(): void;
  selectAll(): void;
  send(channel: string, ...args: unknown[]): void;
};

export type EditMenuRoutingTarget =
  | { kind: "native"; contents: NativeEditWebContents }
  | { kind: "host"; contents: NativeEditWebContents }
  | { kind: "none" };

/**
 * Embedded `<webview>` guests, DevTools, and cross-origin/sandboxed `<iframe>` subframes
 * cannot be inspected from the host renderer document. Keep all native edit menu items
 * enabled so OS menu shortcuts reach Chromium's native editing pipeline.
 */
export const NATIVE_EDIT_COMMAND_STATE: EditCommandState = {
  canUndo: true,
  canRedo: true,
  canCut: true,
  canCopy: true,
  canPaste: true,
  canSelectAll: true,
  canDictate: true,
  pasteTarget: "rich",
};

function hasFocusedSubframe(contents: NativeEditWebContents): boolean {
  return Boolean(contents.focusedFrame?.parent);
}

/**
 * Classifies where an Edit menu command or enabled-state query should route:
 * - `"native"` for non-host WebContents (`<webview>` guests, docked/detached DevTools)
 *   or focused subframes (`<iframe>`) inside a host BrowserWindow
 * - `"host"` for the top-level host renderer document (Composer, Monaco, Terminal, inputs)
 * - `"none"` when no live WebContents is available
 */
export function resolveEditMenuRoutingTarget(input: {
  focusedContents: NativeEditWebContents | null | undefined;
  ownerWindowWebContentsId: number | null | undefined;
  fallbackHostContents?: NativeEditWebContents | null | undefined;
}): EditMenuRoutingTarget {
  const { focusedContents, ownerWindowWebContentsId, fallbackHostContents } = input;
  if (focusedContents && !focusedContents.isDestroyed()) {
    const isHostWindowMainContents =
      ownerWindowWebContentsId != null && ownerWindowWebContentsId === focusedContents.id;
    if (!isHostWindowMainContents || hasFocusedSubframe(focusedContents)) {
      return { kind: "native", contents: focusedContents };
    }
    return { kind: "host", contents: focusedContents };
  }
  if (fallbackHostContents && !fallbackHostContents.isDestroyed()) {
    if (hasFocusedSubframe(fallbackHostContents)) {
      return { kind: "native", contents: fallbackHostContents };
    }
    return { kind: "host", contents: fallbackHostContents };
  }
  return { kind: "none" };
}

export function resolveEffectiveEditCommandState(
  targetKind: EditMenuRoutingTarget["kind"],
  hostState: EditCommandState,
): EditCommandState {
  if (targetKind === "native") {
    return NATIVE_EDIT_COMMAND_STATE;
  }
  return hostState;
}

export function executeNativeWebContentsEditCommand(
  contents: Pick<NativeEditWebContents, "undo" | "redo" | "cut" | "copy" | "paste" | "selectAll">,
  command: EditCommand,
): void {
  switch (command) {
    case "undo":
      contents.undo();
      break;
    case "redo":
      contents.redo();
      break;
    case "cut":
      contents.cut();
      break;
    case "copy":
      contents.copy();
      break;
    case "paste":
      contents.paste();
      break;
    case "selectAll":
      contents.selectAll();
      break;
  }
}

export function dispatchEditMenuCommand(
  target: EditMenuRoutingTarget,
  command: EditCommand,
): boolean {
  if (target.kind === "native") {
    executeNativeWebContentsEditCommand(target.contents, command);
    return true;
  }
  if (target.kind === "host") {
    target.contents.send("desktop:edit-command", command);
    return true;
  }
  return false;
}
