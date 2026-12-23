import { Suspense, lazy, useEffect } from "react";

import {
  isWorkspaceReferenceDirectoryPath,
  normalizeWorkspaceReferenceDirectoryPath,
} from "@spiritagent/api/workspace-file-reference-query";

import { ExtensionMessageBoxHost } from "@/components/extension-message-box-host";
import { ExtensionViewHost } from "@/components/extension-view-host";
import { TaskInstanceLimitDialog } from "@/components/task-instance-limit-dialog";
import { WorkspaceCapabilityTrustDialog } from "@/components/workspace-capability-trust-dialog";
import { useLatchedOpen } from "@/components/app-shell/use-shell-overlay-state";
import type { SettingsSearchTarget } from "@/components/settings/settings-search";
import type { useComposerController } from "@/hooks/useComposerController";
import type { DesktopRuntime } from "@/hooks/useDesktopRuntime";
import type { useWorkspaceToolsController } from "@/hooks/useWorkspaceToolsController";
import { isMarkdownPath } from "@spiritagent/ui/rendering/file-picker-path";
import { pruneExtensionSearchCache } from "@/lib/extension-search";
import { runTaskByKey } from "@/lib/task-run-service";
import type { DesktopSnapshot } from "@spiritagent/api/types";

import type { QuickPickerTab } from "@/components/quick-picker-dialog";

const QuickPickerDialog = lazy(() =>
  import("@/components/quick-picker-dialog").then((mod) => ({ default: mod.QuickPickerDialog })),
);

export interface AppGlobalOverlaysProps {
  pickerTab: QuickPickerTab | null;
  setPickerTab(tab: QuickPickerTab | null): void;
  runtime: DesktopRuntime;
  snapshot: DesktopSnapshot | null;
  composer: ReturnType<typeof useComposerController>;
  workspaceTools: ReturnType<typeof useWorkspaceToolsController>;
  shellUnderlayHidden: boolean;
  onSelectSession(sessionId: string): void;
  onOpenSettingsTarget(target: SettingsSearchTarget): void;
}

export function AppGlobalOverlays({
  runtime,
  snapshot,
  composer,
  workspaceTools,
  shellUnderlayHidden,
  pickerTab,
  setPickerTab,
  onSelectSession,
  onOpenSettingsTarget,
}: AppGlobalOverlaysProps) {
  const tab = shellUnderlayHidden ? null : pickerTab;
  const pickerMounted = useLatchedOpen(tab !== null);
  const extensionsList = snapshot?.extensionsList;
  useEffect(() => pruneExtensionSearchCache(extensionsList), [extensionsList]);

  return (
    <>
      <ExtensionViewHost
        extensionsList={snapshot?.extensionsList}
        sessionKey={snapshot?.activeSession?.sessionId}
        hostRequest={snapshot?.pendingExtensionUi}
        onHostResult={runtime.resolveExtensionUi}
        onRequest={runtime.invokeExtensionPageRequest}
      />

      <ExtensionMessageBoxHost
        pendingRequests={snapshot?.pendingExtensionHostRequests}
        onReply={runtime.replyExtensionHostRequest}
      />

      <Suspense fallback={null}>
        {pickerMounted ? (
          <QuickPickerDialog
            tab={tab}
            onTabChange={setPickerTab}
            onSelect={composer.runActionPickerItem}
            onSavePatch={runtime.saveSettingsPatch}
            taskItems={runtime.taskMenuItems}
            onRunTask={(key) => void runTaskByKey(key)}
            isItemDisabled={composer.isActionPickerItemDisabled}
            shouldIncludeItem={composer.filterActionPickerItem}
            workspaceRoot={snapshot?.workspaceRoot ?? ""}
            workspaceBinding={snapshot?.workspaceBinding ?? "project"}
            recentFiles={composer.recentFilePool.fileDisplayPaths}
            onValidateRecentFiles={composer.recentFilePool.validateEntries}
            onOpenWorkspaceFile={(relativePath) => {
              if (isWorkspaceReferenceDirectoryPath(relativePath)) {
                workspaceTools.revealWorkspaceDirectory(
                  normalizeWorkspaceReferenceDirectoryPath(relativePath),
                );
                return;
              }
              workspaceTools.openWorkspaceFile(relativePath, {
                viewMode: isMarkdownPath(relativePath) ? "preview" : "edit",
              });
            }}
            onOpenExternalFile={(absolutePath) => {
              workspaceTools.openEditorFile({
                scope: "external",
                absolutePath,
                viewMode: isMarkdownPath(absolutePath) ? "preview" : "edit",
              });
            }}
            statHostTextFile={runtime.statHostTextFile}
            indexReady={composer.workspaceFileIndex.ready}
            searchWorkspaceFiles={composer.workspaceFileIndex.searchFilesOnly}
            sessions={runtime.sessions}
            userHomeDirectory={snapshot?.userHomeDirectory ?? null}
            onOpenThread={onSelectSession}
            snapshot={snapshot}
            providerInstances={runtime.providerInstances}
            providerCatalog={runtime.providerCatalog}
            onOpenSetting={onOpenSettingsTarget}
            onQueryExtension={runtime.queryExtensionSearch}
            onRunExtensionItem={runtime.runExtensionSearchItem}
            onInvokeExtensionAction={runtime.invokeExtensionAction}
          />
        ) : null}
      </Suspense>

      <TaskInstanceLimitDialog />

      <WorkspaceCapabilityTrustDialog
        // The prompt must not preempt the launch overlay: while the splash/OOBE
        // is up the app body is still hidden, so hold the request until the
        // exit animation has finished.
        pending={shellUnderlayHidden ? undefined : snapshot?.pendingWorkspaceCapabilityTrust}
        busy={runtime.busyAction === "workspaceTrust"}
        onReply={(decision) => {
          void runtime.replyWorkspaceCapabilityTrust(decision);
        }}
      />
    </>
  );
}
