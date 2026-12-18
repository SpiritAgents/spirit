import type { ReactNode } from "react";
import { vi } from "vitest";
import type { ModelPickerModelProfile, ModelRef } from "@spiritagent/ui/model-picker";
import type { AutomationEditor } from "../ui/components/automation-form.js";
import { AutomationProviders } from "../ui/components/automation-providers.js";

export function UiTestProviders({ children }: { children: ReactNode }) {
  return <AutomationProviders dir="ltr">{children}</AutomationProviders>;
}

export function makeEditor(
  activeModel: ModelRef,
  pickerModels: ModelPickerModelProfile[],
  pickerModelsLoaded = true,
): AutomationEditor {
  return {
    workspaces: {
      workspaceRoot: "/workspace/demo",
      workspaceBinding: "project",
      userHomeDirectory: "/home/demo",
      availableWorkspaces: [{ path: "/workspace/demo", label: "demo" }],
      canAdd: false,
    },
    session: { approvalLevel: "default" },
    models: {
      activeModel,
      pickerModels,
      pickerModelsLoaded,
      pickerProviders: [{ id: "studio", displayName: "Studio" }],
      pickerProviderCatalog: [],
    },
    triggerRuntime: {
      contributions: [],
      resolveMenu: vi.fn(async () => ({ items: [] })),
      cancelMenu: vi.fn(async () => {}),
      validate: vi.fn(async () => ({
        kind: "time" as const,
        schedule: { kind: "hourly" as const },
      })),
      openExtensionDetails: vi.fn(),
    },
  };
}
