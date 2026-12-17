/** @vitest-environment jsdom */

import { act, type MouseEvent } from "react";
import { expect, it, vi } from "vitest";

import {
  AnimatedCollapse,
  AnimatedCollapseContent,
  AnimatedCollapseTrigger,
} from "./animated-collapse.js";
import { render } from "./test/render.js";

it("lets the caller cancel a collapse trigger click without blocking later toggles", () => {
  const onClick = vi.fn().mockImplementationOnce((event: MouseEvent) => event.preventDefault());
  const onOpenChange = vi.fn();
  const container = render(
    <AnimatedCollapse defaultOpen={false} onOpenChange={onOpenChange}>
      <AnimatedCollapseTrigger onClick={onClick}>Details</AnimatedCollapseTrigger>
      <AnimatedCollapseContent>Body</AnimatedCollapseContent>
    </AnimatedCollapse>,
  );

  const trigger = container.querySelector("button")!;
  act(() => trigger.click());
  expect(onOpenChange).not.toHaveBeenCalled();
  expect(trigger.getAttribute("aria-expanded")).toBe("false");

  act(() => trigger.click());
  expect(onClick).toHaveBeenCalledTimes(2);
  expect(onOpenChange).toHaveBeenCalledWith(true);
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
});
