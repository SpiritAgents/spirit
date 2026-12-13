/** @vitest-environment jsdom */

import "./setup";

import type { ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { AutomationDetailView } from "@/components/automation-detail-view";
import { TooltipProvider } from "@spiritagent/ui/tooltip";
import type {
  DesktopAutomationDefinition,
  DesktopAutomationDetail,
  DesktopSnapshot,
  DesktopUpdateAutomationRequest,
} from "@spiritagent/api/types";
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

const modelRef = { providerId: "studio", name: "model-alpha" };

const pickerModels: ModelPickerModelProfile[] = [
  {
    providerId: "studio",
    ref: modelRef,
    name: "model-alpha",
    displayName: "Model Alpha",
    profile: { capabilities: ["languageModel"] },
  },
];

const snapshot = {
  workspaceRoot: "/workspace/demo",
  workspaceBinding: "project",
  userHomeDirectory: "/home/demo",
  availableWorkspaces: [{ path: "/workspace/demo", label: "demo" }],
  automationsList: [],
  config: {
    activeModel: modelRef,
    providers: [],
    models: [],
  },
  conversation: {
    approvalLevel: "default",
  },
} as unknown as DesktopSnapshot;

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

function makeDefinition(
  overrides: Partial<DesktopAutomationDefinition> = {},
): DesktopAutomationDefinition {
  return {
    id: "auto-1",
    title: "Daily check",
    overview: "Review status",
    trigger: { kind: "time", schedule: { kind: "hourly" } },
    workspaceRoot: "/workspace/demo",
    modelRef,
    approvalLevel: "default",
    enabled: true,
    createdAtUnixMs: 1,
    updatedAtUnixMs: 1,
    ...overrides,
  };
}

function TestWrapper({ children }: { children: ReactNode }) {
  return (
    <UiTestProviders>
      <TooltipProvider>{children}</TooltipProvider>
    </UiTestProviders>
  );
}

describe("AutomationDetailView save flow", () => {
  test("awaits updateAutomation before refreshing and syncs form to saved definition", async () => {
    let persisted = makeDefinition();
    const saveDeferred = createDeferred<void>();
    const getAutomation = vi.fn(async (): Promise<DesktopAutomationDetail> => ({
      definition: persisted,
      runs: [],
    }));
    const updateAutomation = vi.fn(
      async (_id: string, patch: DesktopUpdateAutomationRequest): Promise<void> => {
        await saveDeferred.promise;
        persisted = { ...persisted, ...patch, updatedAtUnixMs: persisted.updatedAtUnixMs + 1 };
      },
    );

    render(
      <AutomationDetailView
        automationId="auto-1"
        snapshot={snapshot}
        pickerModels={pickerModels}
        pickerProviders={[{ id: "studio", displayName: "Studio" }]}
        onBack={vi.fn()}
        onOpenSession={vi.fn()}
        getAutomation={getAutomation}
        updateAutomation={updateAutomation}
        triggerRuntime={triggerRuntime}
      />,
      { wrapper: TestWrapper },
    );

    await waitFor(() => {
      expect(getAutomation).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(screen.getByRole("tab", { name: "Settings" }));
    const titleInput = (await screen.findByDisplayValue("Daily check")) as HTMLInputElement;
    fireEvent.change(titleInput, { target: { value: "Weekly audit" } });

    const saveButton = screen.getByRole("button", { name: "Save" });
    expect(saveButton.hasAttribute("disabled")).toBe(false);
    fireEvent.click(saveButton);

    // While updateAutomation is pending, getAutomation must NOT have been called again,
    // Save must stay disabled, and the edited input must remain intact.
    expect(updateAutomation).toHaveBeenCalledTimes(1);
    expect(updateAutomation).toHaveBeenCalledWith("auto-1", { title: "Weekly audit" });
    expect(getAutomation).toHaveBeenCalledTimes(1);
    expect(saveButton.hasAttribute("disabled")).toBe(true);
    expect(titleInput.value).toBe("Weekly audit");

    await act(async () => {
      saveDeferred.resolve();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(getAutomation).toHaveBeenCalledTimes(2);
    });
    expect(titleInput.value).toBe("Weekly audit");
    expect(screen.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true);
  });

  test("preserves unsaved edits and shows an alert when save fails", async () => {
    const persisted = makeDefinition();
    const getAutomation = vi.fn(async (): Promise<DesktopAutomationDetail> => ({
      definition: persisted,
      runs: [],
    }));
    const updateAutomation = vi
      .fn<(id: string, patch: DesktopUpdateAutomationRequest) => Promise<void>>()
      .mockRejectedValueOnce(new Error("Disk full"));

    render(
      <AutomationDetailView
        automationId="auto-1"
        snapshot={snapshot}
        pickerModels={pickerModels}
        pickerProviders={[{ id: "studio", displayName: "Studio" }]}
        onBack={vi.fn()}
        onOpenSession={vi.fn()}
        getAutomation={getAutomation}
        updateAutomation={updateAutomation}
        triggerRuntime={triggerRuntime}
      />,
      { wrapper: TestWrapper },
    );

    await waitFor(() => {
      expect(getAutomation).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(screen.getByRole("tab", { name: "Settings" }));
    const titleInput = (await screen.findByDisplayValue("Daily check")) as HTMLInputElement;
    fireEvent.change(titleInput, { target: { value: "Unsaved title" } });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await Promise.resolve();
    });

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Disk full");
    // Must not refresh or overwrite the user's edited draft on error.
    expect(getAutomation).toHaveBeenCalledTimes(1);
    expect(titleInput.value).toBe("Unsaved title");
    expect(screen.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(false);
  });
});
