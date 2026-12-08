/** @vitest-environment jsdom */

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

import "./setup";

import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { WorkspaceCapabilityTrustDialog } from "@/components/workspace-capability-trust-dialog";

const hostApiState = vi.hoisted(() => ({ api: null as unknown }));
vi.mock("@/hooks/useHostApi", () => ({
  useHostApi: () => ({ api: hostApiState.api, error: "", ready: true }),
}));

const HOOK = { event: "sessionStart", command: "hooks/x.sh", resolvedPath: "/repo/hooks/x.sh" };
const TASK = { label: "build", command: "make all", sourcePath: "/repo/.spirit/tasks.json" };

function hooksRequest(overrides = {}) {
  return {
    workspaceRoot: "/repo",
    contentHash: "hooks-hash",
    hashChanged: false,
    hooks: [HOOK],
    ...overrides,
  };
}

function tasksPayload(overrides = {}) {
  return { contentHash: "tasks-hash", hashChanged: false, items: [TASK], ...overrides };
}

function renderDialog(pending, onReply = () => {}) {
  return render(<WorkspaceCapabilityTrustDialog pending={pending} onReply={onReply} />);
}

test("a tasks-only request with a stale top-level hashChanged shows no hooks banner", () => {
  // Even if the payload lies in the hooks domain, the banner follows section presence.
  renderDialog(
    hooksRequest({ hashChanged: true, hooks: [], tasks: tasksPayload({ hashChanged: true }) }),
  );
  expect(screen.queryByText(/Workspace hooks have changed/)).toBeNull();
  expect(screen.queryByText(/Workspace hooks and tasks have changed/)).toBeNull();
  expect(screen.getByText(/Workspace tasks have changed/)).toBeTruthy();
});

test("the three reply buttons emit their decisions", () => {
  const onReply = vi.fn();
  renderDialog(hooksRequest(), onReply);
  fireEvent.click(screen.getByRole("button", { name: /Deny/ }));
  fireEvent.click(screen.getByRole("button", { name: /Always trust/ }));
  fireEvent.click(screen.getByRole("button", { name: /Allow once/ }));
  expect(onReply.mock.calls.map((call) => call[0])).toEqual(["deny", "alwaysTrust", "allowOnce"]);
});

test("opening focuses the dialog body, not an action button", () => {
  renderDialog(hooksRequest());
  expect(document.activeElement instanceof HTMLButtonElement).toBe(false);
});
