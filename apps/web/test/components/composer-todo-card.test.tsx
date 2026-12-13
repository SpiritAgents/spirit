/** @vitest-environment jsdom */

import "./setup";

import { fireEvent, render } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import type { ConversationTodoSnapshot } from "@spiritagent/api/types";
import { ComposerTodoCard, TodoItemsList } from "@/components/composer-todo-card";

const SAMPLE_TODOS: ConversationTodoSnapshot = {
  items: [
    {
      id: "1",
      title: "Audit composer",
      status: "completed",
      createdAtUnixMs: 1_700_000_000_000,
      updatedAtUnixMs: 1_700_000_000_100,
    },
    {
      id: "2",
      title: "Fix overflow",
      status: "in_progress",
      createdAtUnixMs: 1_700_000_000_200,
      updatedAtUnixMs: 1_700_000_000_300,
    },
    {
      id: "3",
      title: "Write tests",
      status: "pending",
      createdAtUnixMs: 1_700_000_000_400,
      updatedAtUnixMs: 1_700_000_000_500,
    },
  ],
};

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

test("caps expanded todo list height with overflow scrolling, focus ring, and reduced-motion guards", () => {
  const { container, getByRole } = render(
    <ComposerTodoCard todos={SAMPLE_TODOS} sessionKey="session-cap" />,
  );

  const card = container.querySelector('[data-spirit-surface="composer-todo-card"]');
  expect(card?.className).toContain("motion-reduce:transition-none");

  const toggle = getByRole("button");
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(toggle.className).toContain("focus-visible:ring-2");
  expect(toggle.className).toContain("focus-visible:ring-inset");

  const controlsId = toggle.getAttribute("aria-controls");
  expect(controlsId).toBeTruthy();
  const panel = controlsId ? document.getElementById(controlsId) : null;
  expect(panel).not.toBeNull();
  expect(panel?.getAttribute("aria-hidden")).toBe("false");
  expect(panel?.className).toContain("motion-reduce:transition-none");

  const list = panel?.querySelector("ul");
  expect(list?.className).toContain("max-h-56");
  expect(list?.className).toContain("overflow-y-auto");
  expect(list?.className).toContain("overscroll-contain");

  const svgs = container.querySelectorAll("svg");
  expect(svgs.length).toBeGreaterThan(0);
  for (const svg of svgs) {
    expect(svg.getAttribute("aria-hidden")).toBe("true");
  }

  const spinner = container.querySelector("svg.animate-spin");
  expect(spinner?.getAttribute("class")).toContain("motion-reduce:animate-none");

  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(panel?.getAttribute("aria-hidden")).toBe("true");
});

test("renders localized sr-only status labels and hides decorative status icons", () => {
  const { container } = render(<TodoItemsList items={SAMPLE_TODOS.items} />);

  const srLabels = Array.from(container.querySelectorAll(".sr-only")).map((node) =>
    node.textContent?.trim(),
  );
  expect(srLabels).toEqual(["Completed", "In Progress", "Pending"]);

  const icons = container.querySelectorAll("svg");
  expect(icons).toHaveLength(3);
  for (const icon of icons) {
    expect(icon.getAttribute("aria-hidden")).toBe("true");
  }
});

test("tolerates throwing localStorage when reading or persisting expanded state", () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new DOMException("Storage disabled", "SecurityError");
  });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("Quota exceeded", "QuotaExceededError");
  });

  const { getByRole } = render(
    <ComposerTodoCard todos={SAMPLE_TODOS} sessionKey="session-private" />,
  );

  const toggle = getByRole("button");
  expect(toggle.getAttribute("aria-expanded")).toBe("true");

  expect(() => fireEvent.click(toggle)).not.toThrow();
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
});
