/** @vitest-environment jsdom */

import "./setup";

import { fireEvent, isInaccessible, render, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import type { ConversationTodoSnapshot } from "@spiritagent/api/types";
import { ComposerTodoCard } from "@/components/composer-todo-card";
import i18n from "@/lib/i18n";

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

test("exposes each task and its status while the controlled panel is expanded", () => {
  const { getByRole } = render(<ComposerTodoCard todos={SAMPLE_TODOS} sessionKey="session-cap" />);
  const toggle = getByRole("button");
  expect(toggle.getAttribute("aria-expanded")).toBe("true");

  const controlsId = toggle.getAttribute("aria-controls");
  expect(controlsId).toBeTruthy();
  const panel = controlsId ? document.getElementById(controlsId) : null;
  expect(panel).not.toBeNull();
  expect(panel?.getAttribute("aria-hidden")).toBe("false");
  const labels = {
    completed: i18n.t("composer.todoStatus.completed"),
    in_progress: i18n.t("composer.todoStatus.inProgress"),
    pending: i18n.t("composer.todoStatus.pending"),
  };
  const rows = within(panel!).getAllByRole("listitem");
  expect(rows).toHaveLength(SAMPLE_TODOS.items.length);
  SAMPLE_TODOS.items.forEach(({ title, status }, index) => {
    const row = within(rows[index]!);
    expect(isInaccessible(row.getByText(title))).toBe(false);
    expect(isInaccessible(row.getByText(labels[status]))).toBe(false);
  });

  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(panel?.getAttribute("aria-hidden")).toBe("true");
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
