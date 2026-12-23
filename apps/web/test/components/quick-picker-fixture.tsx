import type { ComponentProps } from "react";
import { vi } from "vitest";
import { QuickPickerDialog } from "@/components/quick-picker-dialog";
import { AppearanceProvider } from "@/hooks/useAppearance";

// Without a height, the list only renders the first few results.
vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(480);

export type PickerProps = ComponentProps<typeof QuickPickerDialog>;

export function QuickPickerFixture(props: Partial<PickerProps>) {
  return (
    <AppearanceProvider>
      <QuickPickerDialog
        tab="all"
        onTabChange={vi.fn()}
        onSelect={vi.fn()}
        onSavePatch={vi.fn()}
        workspaceRoot="/workspace"
        workspaceBinding="project"
        indexReady
        searchWorkspaceFiles={() => []}
        recentFiles={[]}
        onOpenWorkspaceFile={vi.fn()}
        onOpenExternalFile={vi.fn()}
        sessions={[]}
        userHomeDirectory="/home/user"
        onOpenThread={vi.fn()}
        snapshot={null}
        providerInstances={[]}
        providerCatalog={[]}
        onOpenSetting={vi.fn()}
        onQueryExtension={async () => ({ groups: [] })}
        onRunExtensionItem={vi.fn(async () => {})}
        onInvokeExtensionAction={vi.fn()}
        statHostTextFile={async () => ({ exists: false, isFile: false })}
        {...props}
      />
    </AppearanceProvider>
  );
}
