/** @vitest-environment jsdom */

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

import "./setup";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import {
  WorkspaceCapabilityTrustDialog,
  type WorkspaceCapabilityTrustDialogProps,
} from "@/components/workspace-capability-trust-dialog";
import type { WorkspaceCapabilityTrustRequest } from "@spiritagent/api/types";

const hostApiState = vi.hoisted(() => ({
  api: null as { openPathInDefaultApp?: (path: string) => Promise<void> } | null,
  kind: null as "electron" | "web" | null,
}));
vi.mock("@/hooks/useHostApi", () => ({
  useHostApi: () => ({ api: hostApiState.api, kind: hostApiState.kind, error: "", ready: true }),
}));

afterEach(() => {
  cleanup();
  hostApiState.api = null;
  hostApiState.kind = null;
});

const HOOK = {
  event: "sessionStart" as const,
  command: "hooks/x.sh",
  resolvedPath: "/repo/hooks/x.sh",
};
const TASK = { label: "build", command: "make all", sourcePath: "/repo/.spirit/tasks.json" };
const MCP = {
  name: "docs",
  transport: "stdio" as const,
  detail: "node mcp.js",
  sourcePath: "/repo/.spirit/mcp.json",
};

function hooksRequest(
  overrides: Partial<WorkspaceCapabilityTrustRequest> = {},
): WorkspaceCapabilityTrustRequest {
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

function renderDialog(
  pending: WorkspaceCapabilityTrustRequest | undefined,
  onReply: WorkspaceCapabilityTrustDialogProps["onReply"] = () => {},
) {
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
  fireEvent.click(screen.getByRole("button", { name: /Always Trust/ }));
  fireEvent.click(screen.getByRole("button", { name: /Allow Once/ }));
  expect(onReply.mock.calls.map((call) => call[0])).toEqual(["deny", "alwaysTrust", "allowOnce"]);
});

test("opening focuses the dialog body, not an action button", () => {
  renderDialog(hooksRequest());
  expect(document.activeElement instanceof HTMLButtonElement).toBe(false);
});

test("disables item open actions and omits open-file tooltips on Web Host", () => {
  const openPathInDefaultApp = vi.fn(async () => {
    throw new Error("openPathInDefaultApp is not available on web host");
  });
  hostApiState.api = { openPathInDefaultApp };
  hostApiState.kind = "web";

  renderDialog(
    hooksRequest({
      tasks: tasksPayload(),
      mcp: { contentHash: "mcp-hash", hashChanged: false, items: [MCP] },
    }),
  );

  const hookRow = screen.getByRole("button", { name: /sessionStart/ });
  const taskRow = screen.getByRole("button", { name: /build/ });
  const mcpRow = screen.getByRole("button", { name: /docs \(stdio\)/ });

  for (const row of [hookRow, taskRow, mcpRow]) {
    expect(row.hasAttribute("disabled")).toBe(true);
    expect(row.getAttribute("title")).toBeNull();
    expect(row.classList.contains("cursor-pointer")).toBe(false);
    fireEvent.click(row);
  }

  expect(openPathInDefaultApp).not.toHaveBeenCalled();
});

test("enables item open actions and tooltips on Electron host", () => {
  const openPathInDefaultApp = vi.fn(async (_path: string) => {});
  hostApiState.api = { openPathInDefaultApp };
  hostApiState.kind = "electron";

  renderDialog(
    hooksRequest({
      tasks: tasksPayload(),
      mcp: { contentHash: "mcp-hash", hashChanged: false, items: [MCP] },
    }),
  );

  const hookRow = screen.getByRole("button", { name: /sessionStart/ });
  const taskRow = screen.getByRole("button", { name: /build/ });
  const mcpRow = screen.getByRole("button", { name: /docs \(stdio\)/ });

  for (const row of [hookRow, taskRow, mcpRow]) {
    expect(row.hasAttribute("disabled")).toBe(false);
    expect(row.getAttribute("title")).toBeTruthy();
    expect(row.classList.contains("cursor-pointer")).toBe(true);
    fireEvent.click(row);
  }

  expect(openPathInDefaultApp.mock.calls.map((call) => call[0])).toEqual([
    HOOK.resolvedPath,
    TASK.sourcePath,
    MCP.sourcePath,
  ]);
});
