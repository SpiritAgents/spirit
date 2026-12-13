/** @vitest-environment jsdom */

import { afterEach, describe, expect, test } from "vitest";

import {
  isNativeMenuShortcutOwnerPlatform,
  resolveModCommaSettingsShortcutAction,
  resolveModNNewSessionShortcutAction,
} from "@/lib/desktop-keyboard-shortcut-eligibility";
import { resolveUiLayoutZoomShortcutAction } from "@/lib/ui-layout-scale";

afterEach(() => {
  document.body.replaceChildren();
});

describe("desktop keyboard shortcut platform ownership and guards", () => {
  test("only macOS delegates New Thread, Settings, and Zoom shortcuts to native menu accelerators", () => {
    expect(isNativeMenuShortcutOwnerPlatform("darwin")).toBe(true);
    expect(isNativeMenuShortcutOwnerPlatform("win32")).toBe(false);
    expect(isNativeMenuShortcutOwnerPlatform("linux")).toBe(false);
    expect(isNativeMenuShortcutOwnerPlatform(undefined)).toBe(false);
  });

  test("Mod+N respects editable input guards and ignores Shift/Alt modifiers", () => {
    const input = document.createElement("input");
    const textarea = document.createElement("textarea");
    const composerSurface = document.createElement("div");
    composerSurface.dataset.spiritSurface = "composer-surface";
    const composerEditable = document.createElement("div");
    composerEditable.contentEditable = "true";
    composerSurface.append(composerEditable);
    document.body.append(input, textarea, composerSurface);

    expect(
      resolveModNNewSessionShortcutAction({
        defaultPrevented: false,
        key: "n",
        shiftKey: false,
        altKey: false,
        modPressed: true,
        target: document.body,
      }),
    ).toBe("new-session");

    expect(
      resolveModNNewSessionShortcutAction({
        defaultPrevented: false,
        key: "n",
        shiftKey: false,
        altKey: false,
        modPressed: true,
        target: composerEditable,
      }),
    ).toBe("new-session");

    expect(
      resolveModNNewSessionShortcutAction({
        defaultPrevented: false,
        key: "n",
        shiftKey: false,
        altKey: false,
        modPressed: true,
        target: input,
      }),
    ).toBeNull();

    expect(
      resolveModNNewSessionShortcutAction({
        defaultPrevented: false,
        key: "n",
        shiftKey: false,
        altKey: false,
        modPressed: true,
        target: textarea,
      }),
    ).toBeNull();

    expect(
      resolveModNNewSessionShortcutAction({
        defaultPrevented: false,
        key: "N",
        shiftKey: true,
        altKey: false,
        modPressed: true,
        target: document.body,
      }),
    ).toBeNull();

    expect(
      resolveModCommaSettingsShortcutAction(
        {
          defaultPrevented: false,
          key: ",",
          shiftKey: false,
          altKey: false,
          modPressed: true,
          target: input,
        },
        { activeSurface: "conversation" },
      ),
    ).toBeNull();
  });

  test("zoom shortcut resolver accepts both unshifted = and shifted + for zoom in", () => {
    expect(
      resolveUiLayoutZoomShortcutAction({
        defaultPrevented: false,
        modPressed: true,
        altKey: false,
        key: "=",
      }),
    ).toBe("in");
    expect(
      resolveUiLayoutZoomShortcutAction({
        defaultPrevented: false,
        modPressed: true,
        altKey: false,
        key: "+",
      }),
    ).toBe("in");
    expect(
      resolveUiLayoutZoomShortcutAction({
        defaultPrevented: false,
        modPressed: true,
        altKey: false,
        key: "-",
      }),
    ).toBe("out");
    expect(
      resolveUiLayoutZoomShortcutAction({
        defaultPrevented: false,
        modPressed: true,
        altKey: false,
        key: "0",
      }),
    ).toBe("reset");
  });
});
