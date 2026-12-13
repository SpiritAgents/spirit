import { Suspense, lazy } from "react";

import {
  isWorkspaceReferenceDirectoryPath,
  normalizeWorkspaceReferenceDirectoryPath,
} from "@spiritagent/api/workspace-file-reference-query";

import { ExtensionMessageBoxHost } from "@/components/extension-message-box-host";
import { ExtensionViewHost } from "@/components/extension-view-host";
import { TaskInstanceLimitDialog } from "@/components/task-instance-limit-dialog";
import { WorkspaceCapabilityTrustDialog } from "@/components/workspace-capability-trust-dialog";
import { useLatchedOpen } from "@/components/app-shell/use-shell-overlay-state";
import type { useComposerController } from "@/hooks/useComposerController";
import type { DesktopRuntime } from "@/hooks/useDesktopRuntime";
import type { useWorkspaceToolsController } from "@/hooks/useWorkspaceToolsController";
import { isMarkdownPath } from "@spiritagent/ui/rendering/file-picker-path";
import { runTaskByKey } from "@/lib/task-run-service";
import type { DesktopSnapshot } from "@spiritagent/api/types";

const ActionPickerDialog = lazy(() =>
  import("@/components/action-picker-dialog").then((mod) => ({
    default: mod.ActionPickerDialog,
  })),
);
const WorkspaceFilePickerDialog = lazy(() =>
  import("@/components/workspace-file-picker-dialog").then((mod) => ({
    default: mod.WorkspaceFilePickerDialog,
  })),
);

export interface AppGlobalOverlaysProps {
  runtime: DesktopRuntime;
  snapshot: DesktopSnapshot | null;
  composer: ReturnType<typeof useComposerController>;
  workspaceTools: ReturnType<typeof useWorkspaceToolsController>;
  shellUnderlayHidden: boolean;
}

export function AppGlobalOverlays({
  runtime,
  snapshot,
  composer,
  workspaceTools,
  shellUnderlayHidden,
}: AppGlobalOverlaysProps) {
  const actionPickerOpen = !shellUnderlayHidden && composer.actionPickerOpen;
  const filePickerOpen = !shellUnderlayHidden && composer.filePickerOpen;
  const actionPickerMounted = useLatchedOpen(actionPickerOpen);
  const filePickerMounted = useLatchedOpen(filePickerOpen);

  return (
    <>
      <ExtensionViewHost
        extensionsList={snapshot?.extensionsList}
        sessionKey={snapshot?.activeSession?.sessionId}
        hostRequest={snapshot?.pendingExtensionUi}
        onHostResult={runtime.resolveExtensionUi}
        onRequest={runtime.invokeExtensionViewRequest}
      />

      <ExtensionMessageBoxHost
        pendingRequests={snapshot?.pendingExtensionHostRequests}
        onReply={runtime.replyExtensionHostRequest}
      />

      <Suspense fallback={null}>
        {actionPickerMounted ? (
          <ActionPickerDialog
            open={actionPickerOpen}
            onOpenChange={composer.setActionPickerOpen}
            onSelect={composer.runActionPaletteItem}
            onSavePatch={runtime.saveSettingsPatch}
            taskItems={runtime.taskMenuItems}
            onRunTask={(key) => void runTaskByKey(key)}
            isItemDisabled={composer.isActionPaletteItemDisabled}
            shouldIncludeItem={composer.filterActionPaletteItem}
          />
        ) : null}
      </Suspense>

      <TaskInstanceLimitDialog />

      <Suspense fallback={null}>
        {filePickerMounted ? (
          <WorkspaceFilePickerDialog
            open={filePickerOpen}
            onOpenChange={composer.setFilePickerOpen}
            workspaceRoot={snapshot?.workspaceRoot ?? ""}
            workspaceBinding={snapshot?.workspaceBinding ?? "project"}
            recentFiles={composer.recentFilePool.fileDisplayPaths}
            onValidateRecentFiles={composer.recentFilePool.validateEntries}
            onOpenPlan={() => workspaceTools.openWorkspacePlan()}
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
          />
        ) : null}
      </Suspense>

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
