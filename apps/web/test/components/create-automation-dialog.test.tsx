/** @vitest-environment jsdom */

import "./setup";

import type { ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { CreateAutomationDialog } from "@/components/create-automation-dialog";
import { TooltipProvider } from "@spiritagent/ui/tooltip";
import type { DesktopCreateAutomationRequest, DesktopSnapshot } from "@spiritagent/api/types";
import type { ModelPickerModelProfile } from "@spiritagent/ui/model-picker";
import { UiTestProviders } from "./ui-test-providers";

const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
});

const validModelRef = { providerId: "studio", name: "model-alpha" };
const staleModelRef = { providerId: "studio", name: "removed-model" };

const pickerModels: ModelPickerModelProfile[] = [
  {
    providerId: "studio",
    ref: validModelRef,
    name: "model-alpha",
    displayName: "Model Alpha",
    profile: { capabilities: ["languageModel"] },
  },
];

function makeSnapshot(activeModel = validModelRef): DesktopSnapshot {
  return {
    workspaceRoot: "/workspace/demo",
    workspaceBinding: "project",
    userHomeDirectory: "/home/demo",
    availableWorkspaces: [{ path: "/workspace/demo", label: "demo" }],
    config: {
      activeModel,
      providers: [],
      models: [],
    },
    conversation: {
      approvalLevel: "default",
    },
  } as unknown as DesktopSnapshot;
}

const triggerRuntime = {
  contributions: [],
  supportsExtensionTriggers: false,
  resolveMenu: vi.fn(async () => ({ items: [] })),
  cancelMenu: vi.fn(async () => {}),
  validate: vi.fn(async () => ({
    kind: "time" as const,
    schedule: { kind: "hourly" as const },
  })),
};

function TestWrapper({ children }: { children: ReactNode }) {
  return (
    <UiTestProviders>
      <TooltipProvider>{children}</TooltipProvider>
    </UiTestProviders>
  );
}

describe("CreateAutomationDialog", () => {
  test("associates accessible labels with title and overview inputs", () => {
    render(
      <CreateAutomationDialog
        open
        onOpenChange={vi.fn()}
        snapshot={makeSnapshot()}
        pickerModels={pickerModels}
        pickerProviders={[{ id: "studio", displayName: "Studio" }]}
        onSubmit={vi.fn(async () => {})}
        triggerRuntime={triggerRuntime}
      />,
      { wrapper: TestWrapper },
    );

    const titleInput = screen.getByLabelText("Automation title") as HTMLInputElement;
    const overviewInput = screen.getByLabelText(
      "Briefly explain what this automation should do",
    ) as HTMLTextAreaElement;

    expect(titleInput.tagName).toBe("INPUT");
    expect(titleInput.labels?.length).toBe(1);
    expect(overviewInput.tagName).toBe("TEXTAREA");
    expect(overviewInput.labels?.length).toBe(1);
  });

  test("disables Create and shows a hint when activeModel is not in pickerModels", () => {
    render(
      <CreateAutomationDialog
        open
        onOpenChange={vi.fn()}
        snapshot={makeSnapshot(staleModelRef)}
        pickerModels={pickerModels}
        pickerModelsLoaded
        pickerProviders={[{ id: "studio", displayName: "Studio" }]}
        onSubmit={vi.fn(async () => {})}
        triggerRuntime={triggerRuntime}
      />,
      { wrapper: TestWrapper },
    );

    fireEvent.change(screen.getByLabelText("Automation title"), {
      target: { value: "Hourly audit" },
    });
    fireEvent.change(screen.getByLabelText("Briefly explain what this automation should do"), {
      target: { value: "Check build status" },
    });

    expect(screen.getByRole("status").textContent).toContain("no longer available");
    expect(screen.getByRole("button", { name: "Create" }).hasAttribute("disabled")).toBe(true);
  });

  test("awaits onSubmit before closing, preserves draft on error, and closes on success", async () => {
    const firstSubmit = createDeferred<void>();
    const secondSubmit = createDeferred<void>();
    const onSubmit = vi
      .fn<(request: DesktopCreateAutomationRequest) => Promise<void>>()
      .mockImplementationOnce(() => firstSubmit.promise)
      .mockImplementationOnce(() => secondSubmit.promise);
    const onOpenChange = vi.fn();

    render(
      <CreateAutomationDialog
        open
        onOpenChange={onOpenChange}
        snapshot={makeSnapshot()}
        pickerModels={pickerModels}
        pickerProviders={[{ id: "studio", displayName: "Studio" }]}
        onSubmit={onSubmit}
        triggerRuntime={triggerRuntime}
      />,
      { wrapper: TestWrapper },
    );

    const titleInput = screen.getByLabelText("Automation title") as HTMLInputElement;
    const overviewInput = screen.getByLabelText(
      "Briefly explain what this automation should do",
    ) as HTMLTextAreaElement;
    fireEvent.change(titleInput, { target: { value: "Hourly audit" } });
    fireEvent.change(overviewInput, { target: { value: "Check build status" } });

    const createButton = screen.getByRole("button", { name: "Create" });
    const cancelButton = screen.getByRole("button", { name: "Cancel" });
    fireEvent.click(createButton);

    // Must not close before onSubmit finishes, and buttons stay disabled while submitting.
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(createButton.hasAttribute("disabled")).toBe(true);
    expect(cancelButton.hasAttribute("disabled")).toBe(true);

    // On failure, dialog remains open with draft intact and renders inline alert.
    await act(async () => {
      firstSubmit.reject(new Error("Invalid schedule"));
      await Promise.resolve();
    });

    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("Invalid schedule");
    expect(titleInput.value).toBe("Hourly audit");
    expect(overviewInput.value).toBe("Check build status");
    expect(createButton.hasAttribute("disabled")).toBe(false);

    // Retry succeeds -> dialog closes.
    fireEvent.click(createButton);
    await act(async () => {
      secondSubmit.resolve();
      await Promise.resolve();
    });

    expect(onSubmit).toHaveBeenCalledTimes(2);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
