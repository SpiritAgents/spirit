/** @vitest-environment jsdom */

import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, test } from "vitest";

import { useEditCommandStateSync } from "../../src/hooks/useEditCommandStateSync";
import { resetEditCommandTargetsForTests } from "../../src/lib/edit-command-targets";
import type { EditCommandState } from "../../src/lib/edit-command-state";

function setDesktopBridge(bridge: unknown) {
  Object.defineProperty(window, "spiritDesktop", {
    configurable: true,
    writable: true,
    value: bridge,
  });
}

afterEach(() => {
  cleanup();
  resetEditCommandTargetsForTests();
  document.body.replaceChildren();
  setDesktopBridge(undefined);
});

describe("useEditCommandStateSync", () => {
  test("refreshes canPaste on window focus after copying in another application", () => {
    let clipboardState = { hasText: false, hasImage: false, hasFile: false };
    const syncedStates: EditCommandState[] = [];

    setDesktopBridge({
      platform: "darwin",
      readClipboardText: () => (clipboardState.hasText ? "copied externally" : ""),
      readClipboardContentKinds: () => clipboardState,
      syncEditCommandState: (state: EditCommandState) => {
        syncedStates.push(state);
      },
      subscribeEditCommand: () => () => {},
      subscribeEditCommandStateRequest: () => () => {},
    });

    const input = document.createElement("input");
    input.type = "text";
    document.body.append(input);
    input.focus();

    const latestState: { current: EditCommandState | null } = { current: null };
    function Harness() {
      const { state } = useEditCommandStateSync();
      latestState.current = state;
      return null;
    }

    render(<Harness />);

    expect(latestState.current?.canPaste).toBe(false);
    expect(latestState.current?.pasteTarget).toBe("text");
    expect(syncedStates.at(-1)?.canPaste).toBe(false);

    // Simulate copying text in another app and Cmd+Tabbing back to Spirit.
    clipboardState = { hasText: true, hasImage: false, hasFile: false };
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    expect(latestState.current?.canPaste).toBe(true);
    expect(syncedStates.at(-1)?.canPaste).toBe(true);

    // Simulate clearing the clipboard externally and returning via visibilitychange.
    clipboardState = { hasText: false, hasImage: false, hasFile: false };
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });

    expect(latestState.current?.canPaste).toBe(false);
    expect(syncedStates.at(-1)?.canPaste).toBe(false);
  });
});
