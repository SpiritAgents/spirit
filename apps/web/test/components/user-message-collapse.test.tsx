/** @vitest-environment jsdom */

import "./setup";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { UserMessageCollapse } from "@/components/user-message-collapse";
import { AsyncBlockScrollAnchorProvider } from "@spiritagent/ui/rendering";

const LINE_PX = 20;
let contentHeightPx = 0;

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  // jsdom has no layout. Reduced motion skips the animations it cannot run.
  document.documentElement.classList.add("spirit-reduce-motion");
  document.documentElement.style.lineHeight = `${LINE_PX}px`;
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(() => contentHeightPx);
  Element.prototype.getAnimations ??= () => [];
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.documentElement.removeAttribute("class");
  document.documentElement.removeAttribute("style");
});

function message(stateKey: string, text = "Prompt") {
  return (
    <UserMessageCollapse stateKey={stateKey} text={text}>
      <p>{text}</p>
    </UserMessageCollapse>
  );
}

test("only a message well past the line limit gets a control", () => {
  contentHeightPx = 13 * LINE_PX;
  const { unmount } = render(message("thread-a:1"));
  expect(screen.queryByRole("button")).toBeNull();
  unmount();

  contentHeightPx = 20 * LINE_PX;
  render(message("thread-a:2"));
  expect(screen.getByRole("button").getAttribute("aria-expanded")).toBe("false");
});

test("the open state survives a virtualized remount and stays with its own message", () => {
  contentHeightPx = 40 * LINE_PX;
  const { unmount } = render(message("thread-a:3"));
  fireEvent.click(screen.getByRole("button"));
  expect(screen.getByRole("button").getAttribute("aria-expanded")).toBe("true");
  unmount();

  const remounted = render(message("thread-a:3"));
  expect(screen.getByRole("button").getAttribute("aria-expanded")).toBe("true");
  remounted.unmount();

  // A rewind reuses the id for a new prompt.
  const replaced = render(message("thread-a:3", "Another prompt"));
  expect(screen.getByRole("button").getAttribute("aria-expanded")).toBe("false");
  replaced.unmount();

  render(message("thread-b:3"));
  expect(screen.getByRole("button").getAttribute("aria-expanded")).toBe("false");
});

test("opening grows in place and closing keeps the reading position", () => {
  contentHeightPx = 40 * LINE_PX;
  const notifyAsyncBlockWillGrow = vi.fn();
  const notifyAsyncBlockWillResize = vi.fn();
  render(
    <AsyncBlockScrollAnchorProvider
      value={{
        getCachedHeight: () => undefined,
        setCachedHeight: () => {},
        notifyAsyncBlockWillResize,
        notifyAsyncBlockWillGrow,
      }}
    >
      {message("thread-a:4")}
    </AsyncBlockScrollAnchorProvider>,
  );

  fireEvent.click(screen.getByRole("button"));
  expect(notifyAsyncBlockWillGrow).toHaveBeenCalledOnce();
  expect(notifyAsyncBlockWillResize).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button"));
  expect(notifyAsyncBlockWillResize).toHaveBeenCalledOnce();
  expect(notifyAsyncBlockWillGrow).toHaveBeenCalledOnce();
});
