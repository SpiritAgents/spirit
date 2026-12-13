/** @vitest-environment jsdom */

import "./setup";

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { BranchCheckoutDialog } from "@/components/branch-checkout-dialog";
import { WorkspaceFilePickerDialog } from "@/components/workspace-file-picker-dialog";
import type { DesktopSnapshot } from "@spiritagent/api/types";
import { UiTestProviders } from "./ui-test-providers";

describe("WorkspaceFilePickerDialog indexing state in No-Workspace vs Project mode", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("does not show Indexing… forever in No-Workspace mode when indexReady is false", async () => {
    const statHostTextFile = vi.fn(async () => ({ exists: false, isFile: false }));
    render(
      <UiTestProviders>
        <WorkspaceFilePickerDialog
          open
          onOpenChange={() => {}}
          workspaceRoot=""
          workspaceBinding="none"
          indexReady={false}
          searchWorkspaceFiles={() => []}
          recentFiles={[]}
          onOpenWorkspaceFile={() => {}}
          onOpenExternalFile={() => {}}
          statHostTextFile={statHostTextFile}
        />
      </UiTestProviders>,
    );

    expect(screen.queryByText(/Indexing/i)).toBeNull();
    expect(screen.getByText("No matching files")).toBeTruthy();

    // Typing a nonexistent absolute path in No-Workspace mode reports path-not-found instead of Indexing…
    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "/does/not/exist.txt" } });
    await waitFor(() => {
      expect(screen.getByText("No file exists at that path")).toBeTruthy();
    });
    expect(screen.queryByText(/Indexing/i)).toBeNull();
  });

  test("shows Indexing… while a project workspace index is still building", () => {
    render(
      <UiTestProviders>
        <WorkspaceFilePickerDialog
          open
          onOpenChange={() => {}}
          workspaceRoot="/workspace"
          workspaceBinding="project"
          indexReady={false}
          searchWorkspaceFiles={() => []}
          recentFiles={[]}
          onOpenWorkspaceFile={() => {}}
          onOpenExternalFile={() => {}}
          statHostTextFile={async () => ({ exists: false, isFile: false })}
        />
      </UiTestProviders>,
    );

    expect(screen.getByText("Indexing workspace files…")).toBeTruthy();
  });
});

describe("BranchCheckoutDialog cancel and confirm lifecycle", () => {
  const gitFixture = {
    isRepository: true,
    branch: "main",
    selectedBranch: "feature/demo",
    branches: ["main", "feature/demo"],
    workLocation: "local",
  } as unknown as DesktopSnapshot["git"];

  test("closes via onOpenChange(false) when Cancel is clicked and dispatches confirm actions", () => {
    const onOpenChange = vi.fn();
    const onConfirmCheckout = vi.fn();
    const onDiscardAndCheckout = vi.fn();

    const { rerender } = render(
      <UiTestProviders>
        <BranchCheckoutDialog
          open
          onOpenChange={onOpenChange}
          branchCheckoutBlockedByChanges={false}
          git={gitFixture}
          commitBusy={false}
          onConfirmCheckout={onConfirmCheckout}
          onDiscardAndCheckout={onDiscardAndCheckout}
        />
      </UiTestProviders>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);

    fireEvent.click(screen.getByRole("button", { name: "Switch & Send" }));
    expect(onConfirmCheckout).toHaveBeenCalledTimes(1);
    expect(onDiscardAndCheckout).not.toHaveBeenCalled();

    rerender(
      <UiTestProviders>
        <BranchCheckoutDialog
          open
          onOpenChange={onOpenChange}
          branchCheckoutBlockedByChanges
          git={gitFixture}
          commitBusy={false}
          onConfirmCheckout={onConfirmCheckout}
          onDiscardAndCheckout={onDiscardAndCheckout}
        />
      </UiTestProviders>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Discard Changes & Switch" }));
    expect(onDiscardAndCheckout).toHaveBeenCalledTimes(1);
  });
});
