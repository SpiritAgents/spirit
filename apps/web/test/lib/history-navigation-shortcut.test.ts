/** @vitest-environment jsdom */

import { afterEach, describe, expect, test } from "vitest";

import { resolveModBracketHistoryShortcutAction } from "@/lib/desktop-keyboard-shortcut-eligibility";
import { modBracketShortcutKbdKeys } from "@/lib/desktop-shell";

function setDesktopBridge(bridge: Record<string, unknown> | undefined) {
  Object.defineProperty(window, "spiritDesktop", {
    configurable: true,
    writable: true,
    value: bridge,
  });
}

afterEach(() => {
  setDesktopBridge(undefined);
  document.body.innerHTML = "";
});

describe("resolveModBracketHistoryShortcutAction", () => {
  test("matches Mod+BracketLeft as back and Mod+BracketRight as forward", () => {
    expect(
      resolveModBracketHistoryShortcutAction({
        defaultPrevented: false,
        modPressed: true,
        shiftKey: false,
        altKey: false,
        code: "BracketLeft",
        target: document.body,
      }),
    ).toBe("back");

    expect(
      resolveModBracketHistoryShortcutAction({
        defaultPrevented: false,
        modPressed: true,
        shiftKey: false,
        altKey: false,
        code: "BracketRight",
        target: document.body,
      }),
    ).toBe("forward");
  });

  test("ignores Shift, Alt, missing mod, defaultPrevented, or other keys", () => {
    expect(
      resolveModBracketHistoryShortcutAction({
        defaultPrevented: false,
        modPressed: true,
        shiftKey: true,
        altKey: false,
        code: "BracketLeft",
        target: document.body,
      }),
    ).toBeNull();

    expect(
      resolveModBracketHistoryShortcutAction({
        defaultPrevented: false,
        modPressed: true,
        shiftKey: false,
        altKey: true,
        code: "BracketRight",
        target: document.body,
      }),
    ).toBeNull();

    expect(
      resolveModBracketHistoryShortcutAction({
        defaultPrevented: false,
        modPressed: false,
        shiftKey: false,
        altKey: false,
        code: "BracketLeft",
        target: document.body,
      }),
    ).toBeNull();

    expect(
      resolveModBracketHistoryShortcutAction({
        defaultPrevented: true,
        modPressed: true,
        shiftKey: false,
        altKey: false,
        code: "BracketLeft",
        target: document.body,
      }),
    ).toBeNull();

    expect(
      resolveModBracketHistoryShortcutAction({
        defaultPrevented: false,
        isComposing: true,
        modPressed: true,
        shiftKey: false,
        altKey: false,
        code: "BracketLeft",
        target: document.body,
      }),
    ).toBeNull();

    expect(
      resolveModBracketHistoryShortcutAction({
        defaultPrevented: false,
        isComposing: true,
        modPressed: true,
        shiftKey: false,
        altKey: false,
        code: "BracketRight",
        target: document.body,
      }),
    ).toBeNull();
  });

  test("allows standard inputs (e.g. marketplace search) but yields to Monaco, xterm, and open dialogs", () => {
    const searchInput = document.createElement("input");
    document.body.appendChild(searchInput);
    expect(
      resolveModBracketHistoryShortcutAction({
        defaultPrevented: false,
        modPressed: true,
        shiftKey: false,
        altKey: false,
        code: "BracketLeft",
        target: searchInput,
      }),
    ).toBe("back");

    const monaco = document.createElement("div");
    monaco.className = "monaco-editor";
    const monacoInner = document.createElement("textarea");
    monaco.appendChild(monacoInner);
    document.body.appendChild(monaco);
    expect(
      resolveModBracketHistoryShortcutAction({
        defaultPrevented: false,
        modPressed: true,
        shiftKey: false,
        altKey: false,
        code: "BracketRight",
        target: monacoInner,
      }),
    ).toBeNull();

    const xterm = document.createElement("div");
    xterm.className = "xterm";
    const xtermInner = document.createElement("textarea");
    xterm.appendChild(xtermInner);
    document.body.appendChild(xterm);
    expect(
      resolveModBracketHistoryShortcutAction({
        defaultPrevented: false,
        modPressed: true,
        shiftKey: false,
        altKey: false,
        code: "BracketLeft",
        target: xtermInner,
      }),
    ).toBeNull();

    const dialog = document.createElement("div");
    dialog.setAttribute("data-slot", "dialog-content");
    dialog.setAttribute("data-state", "closed");
    document.body.appendChild(dialog);
    expect(
      resolveModBracketHistoryShortcutAction({
        defaultPrevented: false,
        modPressed: true,
        shiftKey: false,
        altKey: false,
        code: "BracketLeft",
        target: document.body,
      }),
    ).toBe("back");

    dialog.setAttribute("data-state", "open");
    expect(
      resolveModBracketHistoryShortcutAction({
        defaultPrevented: false,
        modPressed: true,
        shiftKey: false,
        altKey: false,
        code: "BracketLeft",
        target: document.body,
      }),
    ).toBeNull();
    dialog.remove();

    const alertDialog = document.createElement("div");
    alertDialog.setAttribute("data-slot", "alert-dialog-content");
    alertDialog.setAttribute("data-state", "closed");
    document.body.appendChild(alertDialog);
    expect(
      resolveModBracketHistoryShortcutAction({
        defaultPrevented: false,
        modPressed: true,
        shiftKey: false,
        altKey: false,
        code: "BracketRight",
        target: document.body,
      }),
    ).toBe("forward");

    alertDialog.setAttribute("data-state", "open");
    expect(
      resolveModBracketHistoryShortcutAction({
        defaultPrevented: false,
        modPressed: true,
        shiftKey: false,
        altKey: false,
        code: "BracketRight",
        target: document.body,
      }),
    ).toBeNull();
  });
});

describe("modBracketShortcutKbdKeys", () => {
  test("returns macOS command chips on darwin and Ctrl chips on win32/linux", () => {
    setDesktopBridge({ platform: "darwin" });
    expect(modBracketShortcutKbdKeys("[")).toEqual(["⌘", "["]);
    expect(modBracketShortcutKbdKeys("]")).toEqual(["⌘", "]"]);

    setDesktopBridge({ platform: "win32" });
    expect(modBracketShortcutKbdKeys("[")).toEqual(["Ctrl", "["]);
    expect(modBracketShortcutKbdKeys("]")).toEqual(["Ctrl", "]"]);
  });
});
