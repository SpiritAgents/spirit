/** @vitest-environment jsdom */

import { createRef, StrictMode } from "react";
import { expect, it, vi } from "vitest";

import { Skeleton } from "./skeleton.js";
import { render, unmount } from "./test/render.js";

it("keeps the skeleton sweep registered across ref changes and stops it on unmount", () => {
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
  const objectRef = createRef<HTMLDivElement>();
  const callbackRef = vi.fn();
  const show = (ref: React.Ref<HTMLDivElement>) =>
    render(
      <StrictMode>
        <Skeleton ref={ref} />
      </StrictMode>,
    );

  show(objectRef);
  const element = objectRef.current!;
  vi.spyOn(element, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 0, 100, 16));
  expect(vi.getTimerCount()).toBe(1);
  vi.advanceTimersToNextFrame();
  expect(element.style.getPropertyValue("--skeleton-shimmer-band")).not.toBe("");
  expect(element.style.getPropertyValue("--skeleton-shimmer-from-x")).not.toBe("");
  expect(element.style.getPropertyValue("--skeleton-shimmer-to-x")).not.toBe("");
  expect(vi.getTimerCount()).toBe(0);

  show(callbackRef);
  expect(objectRef.current).toBeNull();
  expect(callbackRef).toHaveBeenLastCalledWith(element);
  expect(element.style.getPropertyValue("--skeleton-shimmer-band")).not.toBe("");

  unmount();
  expect(callbackRef).toHaveBeenLastCalledWith(null);
  expect(element.style.getPropertyValue("--skeleton-shimmer-band")).toBe("");
  expect(vi.getTimerCount()).toBe(0);
});
