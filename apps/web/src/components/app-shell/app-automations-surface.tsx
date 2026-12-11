import { Suspense, lazy } from "react";

import type { AutomationTriggerRuntime } from "@/components/automation-trigger-menu";
import { DesktopLayoutChromeBar } from "@/components/layout/desktop-layout-chrome-bar";
import { useLatchedOpen } from "@/components/app-shell/use-shell-overlay-state";
import type { useAppSurfaceNavigation } from "@/hooks/useAppSurfaceNavigation";
import type { DesktopRuntime } from "@/hooks/useDesktopRuntime";
import { desktopTranslucencyTintClass } from "@/lib/desktop-translucency-surface";
import { cn } from "@spiritagent/ui/cn";
import type { DesktopSnapshot } from "@spiritagent/api/types";

const AutomationsView = lazy(() =>
  import("@/components/automations-view").then((mod) => ({ default: mod.AutomationsView })),
);
const AutomationDetailView = lazy(() =>
  import("@/components/automation-detail-view").then((mod) => ({
    default: mod.AutomationDetailView,
  })),
);
const CreateAutomationDialog = lazy(() =>
  import("@/components/create-automation-dialog").then((mod) => ({
    default: mod.CreateAutomationDialog,
  })),
);

type SurfaceNav = ReturnType<typeof useAppSurfaceNavigation>;

export interface AppAutomationsSurfaceProps {
  useTranslucency: boolean;
  useContentTranslucency: boolean;
  isElectronShell: boolean;
  runtime: DesktopRuntime;
  snapshot: DesktopSnapshot | null;
  surfaceNav: SurfaceNav;
}

export function AppAutomationsSurface({
  useTranslucency,
  useContentTranslucency,
  isElectronShell,
  runtime,
  snapshot,
  surfaceNav,
}: AppAutomationsSurfaceProps) {
  const createAutomationDialogMounted = useLatchedOpen(surfaceNav.createAutomationDialogOpen);

  const automationTriggerRuntime: AutomationTriggerRuntime = {
    contributions:
      snapshot?.extensionsList.flatMap((extension) => extension.automationTriggers ?? []) ?? [],
    supportsExtensionTriggers: isElectronShell,
    resolveMenu: runtime.resolveAutomationTriggerMenu,
    cancelMenu: runtime.cancelAutomationTriggerMenu,
    validate: runtime.validateAutomationTrigger,
    invokeExtensionAction: runtime.invokeExtensionAction,
  };

  const handleAddWorkspace = () => {
    void runtime.pickWorkspaceDirectory?.().then((path) => {
      if (path) {
        void runtime.rememberWorkspaceRoot(path);
      }
    });
  };

  return (
    <div
      data-spirit-surface="automations-layout"
      className={cn(
        "flex min-h-0 min-w-0 flex-1 flex-col",
        desktopTranslucencyTintClass(useContentTranslucency),
      )}
    >
      <DesktopLayoutChromeBar useTranslucency={useTranslucency} showWorkspaceToggle={false} />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <Suspense fallback={null}>
          {surfaceNav.automationDetailMode && surfaceNav.selectedAutomationId ? (
            <AutomationDetailView
              automationId={surfaceNav.selectedAutomationId}
              snapshot={snapshot}
              pickerModels={runtime.pickerModels}
              pickerProviders={runtime.pickerProviders}
              pickerProviderCatalog={runtime.pickerProviderCatalog}
              onBack={() => {
                surfaceNav.setSelectedAutomationId(null);
                surfaceNav.setActiveSurface("automations");
              }}
              onOpenSession={(sessionId) => {
                surfaceNav.beginSessionNavigation(sessionId);
              }}
              getAutomation={runtime.getAutomation}
              updateAutomation={(id, patch) => void runtime.updateAutomation(id, patch)}
              settingsDisabled={!runtime.apiReady || runtime.busyAction === "automation"}
              triggerRuntime={automationTriggerRuntime}
              onAddWorkspace={handleAddWorkspace}
            />
          ) : (
            <AutomationsView
              snapshot={snapshot}
              apiReady={runtime.apiReady}
              busyAction={runtime.busyAction}
              onGenerateAutomation={() => void surfaceNav.handleGenerateAutomation()}
              onCreateAutomation={() => surfaceNav.setCreateAutomationDialogOpen(true)}
              onOpenAutomation={(automationId) => {
                surfaceNav.setSelectedAutomationId(automationId);
                surfaceNav.setActiveSurface("automation-detail");
              }}
              onDeleteAutomation={async (automationId) => {
                await runtime.deleteAutomation(automationId);
                if (surfaceNav.selectedAutomationId === automationId) {
                  surfaceNav.setSelectedAutomationId(null);
                  surfaceNav.setActiveSurface("automations");
                }
              }}
            />
          )}
        </Suspense>
        <Suspense fallback={null}>
          {createAutomationDialogMounted ? (
            <CreateAutomationDialog
              open={surfaceNav.createAutomationDialogOpen}
              onOpenChange={surfaceNav.setCreateAutomationDialogOpen}
              snapshot={snapshot}
              pickerModels={runtime.pickerModels}
              pickerProviders={runtime.pickerProviders}
              pickerProviderCatalog={runtime.pickerProviderCatalog}
              disabled={!runtime.apiReady || runtime.busyAction === "automation"}
              triggerRuntime={automationTriggerRuntime}
              onSubmit={(request) => void runtime.createAutomation(request)}
              onAddWorkspace={handleAddWorkspace}
            />
          ) : null}
        </Suspense>
      </div>
    </div>
  );
}
