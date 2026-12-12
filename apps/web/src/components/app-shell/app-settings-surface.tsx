import { Suspense, lazy } from "react";

import { DesktopLayoutChromeBar } from "@/components/layout/desktop-layout-chrome-bar";
import type { useAppSurfaceNavigation } from "@/hooks/useAppSurfaceNavigation";
import type { useApprovalPreviewDemo } from "@/hooks/useApprovalPreviewDemo";
import type { useCompactionUiDemo } from "@/hooks/useCompactionUiDemo";
import type { DesktopRuntime } from "@/hooks/useDesktopRuntime";
import type { useLongConversationListDemo } from "@/hooks/useLongConversationListDemo";
import type { useToolCardPreviewDemo } from "@/hooks/useToolCardPreviewDemo";
import { desktopTranslucencyTintClass } from "@/lib/desktop-translucency-surface";
import type { FontPreference } from "@/lib/font";
import { cn } from "@spiritagent/ui/cn";
import type { DesktopSnapshot } from "@spiritagent/api/types";

const SettingsView = lazy(() =>
  import("@/components/settings/settings-view").then((mod) => ({ default: mod.SettingsView })),
);

type SurfaceNav = ReturnType<typeof useAppSurfaceNavigation>;

export interface AppSettingsSurfaceProps {
  useTranslucency: boolean;
  useContentTranslucency: boolean;
  isElectronShell: boolean;
  runtime: DesktopRuntime;
  snapshot: DesktopSnapshot | null;
  surfaceNav: SurfaceNav;
  font: FontPreference;
  onFontChange: (next: FontPreference) => void;
  clickablePointerCursor: boolean;
  onClickablePointerCursorChange: (next: boolean) => void;
  fontSmoothing: boolean;
  onFontSmoothingChange: (next: boolean) => void;
  compactionDemo: ReturnType<typeof useCompactionUiDemo>;
  longConversationListDemo: ReturnType<typeof useLongConversationListDemo>;
  approvalPreviewDemo: ReturnType<typeof useApprovalPreviewDemo>;
  toolCardPreviewDemo: ReturnType<typeof useToolCardPreviewDemo>;
}

export function AppSettingsSurface({
  useTranslucency,
  useContentTranslucency,
  isElectronShell,
  runtime,
  snapshot,
  surfaceNav,
  font,
  onFontChange,
  clickablePointerCursor,
  onClickablePointerCursorChange,
  fontSmoothing,
  onFontSmoothingChange,
  compactionDemo,
  longConversationListDemo,
  approvalPreviewDemo,
  toolCardPreviewDemo,
}: AppSettingsSurfaceProps) {
  return (
    <div
      data-spirit-surface="settings-shell"
      className={cn(
        "flex min-h-0 min-w-0 flex-1 flex-col",
        desktopTranslucencyTintClass(useContentTranslucency),
      )}
    >
      <DesktopLayoutChromeBar useTranslucency={useTranslucency} showWorkspaceToggle={false} />
      <Suspense fallback={null}>
        <SettingsView
          useTranslucency={useTranslucency}
          tab={surfaceNav.settingsTab}
          extensionSettingsId={surfaceNav.extensionSettingsId}
          font={font}
          onFontChange={onFontChange}
          clickablePointerCursor={clickablePointerCursor}
          onClickablePointerCursorChange={onClickablePointerCursorChange}
          fontSmoothing={fontSmoothing}
          onFontSmoothingChange={onFontSmoothingChange}
          settings={runtime.settings}
          snapshot={snapshot}
          providerCatalog={runtime.providerCatalog}
          providerInstances={runtime.providerInstances}
          providerInstancesLoaded={runtime.providerInstancesLoaded}
          apiReady={runtime.apiReady}
          busyAction={runtime.busyAction}
          modelsBusy={runtime.busyAction === "models"}
          modelsPreviewBusy={runtime.busyAction === "modelsPreview"}
          mcpsBusy={runtime.busyAction === "mcps"}
          hooksBusy={runtime.busyAction === "hooks"}
          skillsBusy={runtime.busyAction === "skills"}
          rulesBusy={runtime.busyAction === "rules"}
          extensionsBusy={
            runtime.busyAction === "extensions" || runtime.busyAction === "extensionsImport"
          }
          isElectronShell={isElectronShell}
          onSavePatch={runtime.saveSettingsPatch}
          onPairRemoteControl={runtime.pairRemoteControl}
          onApproveRemoteControlPairing={runtime.approveRemoteControlPairing}
          onRejectRemoteControlPairing={runtime.rejectRemoteControlPairing}
          onCancelRemoteControlPairing={runtime.cancelRemoteControlPairing}
          onRevokeRemoteControlDevice={runtime.revokeRemoteControlDevice}
          onProviderConnect={runtime.providerConnect}
          onProviderDisconnect={runtime.providerDisconnect}
          onProviderModelsRefresh={runtime.providerModelsRefresh}
          onProviderManualModelsAdd={runtime.providerManualModelsAdd}
          onProviderManualModelsRemove={runtime.providerManualModelsRemove}
          onProviderAuthBegin={runtime.providerAuthBegin}
          onProviderAuthPoll={runtime.providerAuthPoll}
          onProviderAuthCancel={runtime.providerAuthCancel}
          onOpenExternalUrl={runtime.openExternalUrl}
          onAddMcpServer={runtime.addMcpServer}
          onUpdateExtensionSettings={runtime.updateExtensionSettings}
          onDeleteMcpServer={runtime.deleteMcpServer}
          onSaveHookEntry={runtime.saveHookEntry}
          onDeleteHookEntry={runtime.deleteHookEntry}
          onInspectMcpServer={runtime.inspectMcpServer}
          onCreateSkill={runtime.createSkill}
          onCreateRule={runtime.createRule}
          onStartCompactionUiDemo={() => {
            longConversationListDemo.stop();
            approvalPreviewDemo.stop();
            toolCardPreviewDemo.stop();
            surfaceNav.handleEnsureConversationSurface();
            compactionDemo.start();
          }}
          onStartLongConversationListDemo={() => {
            compactionDemo.stop();
            approvalPreviewDemo.stop();
            toolCardPreviewDemo.stop();
            surfaceNav.handleEnsureConversationSurface();
            longConversationListDemo.start();
          }}
          onStartApprovalPreviewDemo={() => {
            compactionDemo.stop();
            longConversationListDemo.stop();
            toolCardPreviewDemo.stop();
            surfaceNav.handleEnsureConversationSurface();
            approvalPreviewDemo.start();
          }}
          onStartToolCardPreviewDemo={() => {
            compactionDemo.stop();
            longConversationListDemo.stop();
            approvalPreviewDemo.stop();
            surfaceNav.handleEnsureConversationSurface();
            toolCardPreviewDemo.start();
          }}
          onDeleteSkill={runtime.deleteSkill}
          onDeleteRule={runtime.deleteRule}
          onListDreamsOverview={runtime.listDreamsOverview}
          onGenerateSkillNavigate={() => {
            surfaceNav.handlePrefillComposerSkillChip("create-skill");
          }}
          onGenerateRuleNavigate={() => {
            surfaceNav.handlePrefillComposerSkillChip("create-rule");
          }}
          onGenerateHookNavigate={() => {
            surfaceNav.handlePrefillComposerSkillChip("create-hook");
          }}
        />
      </Suspense>
    </div>
  );
}
