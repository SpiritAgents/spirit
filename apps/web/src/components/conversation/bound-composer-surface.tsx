import type {
  ClipboardEvent as ReactClipboardEvent,
  DragEvent as ReactDragEvent,
  KeyboardEvent as ReactKeyboardEvent,
  RefObject,
} from "react";

import type { DesktopSnapshot } from "@spiritagent/api/types";
import type {
  BrowserElementAttachment,
  ComposerLocalFileAttachmentView,
  ComposerRichInputHandle,
  DesktopAgentMode,
  RichSegment,
} from "@spiritagent/ui/composer";
import { modelRefsEqual } from "@spiritagent/ui/model-picker";

import { ComposerSurface, type ComposerSurfaceProps } from "@/components/composer/composer-surface";
import type { DesktopRuntime } from "@/hooks/useDesktopRuntime";

export type BoundComposerDockBindings = {
  composerSegments: readonly RichSegment[];
  onComposerSegmentsChange: (segments: RichSegment[]) => void;
  onSubmitComposerMessage: () => void;
  composerBrowserElementAttachments: BrowserElementAttachment[];
  onComposerBrowserElementAttachmentsChange: (attachments: BrowserElementAttachment[]) => void;
  composerPlaceholder: string;
  composerAgentModeChipPlaceholder?: string;
  composerLocalFileAttachments: ComposerLocalFileAttachmentView[];
  onComposerAgentModeChange: (mode: DesktopAgentMode) => void;
  onComposerKeyDown: (event: ReactKeyboardEvent<HTMLTextAreaElement>) => void;
  onComposerCursorCodeUnitsChange: (selectionStart: number) => void;
  composerCanSend: boolean;
  composerHasPayload: boolean;
  conversationInterruptible: boolean;
  composerBusy: boolean;
  onPickLocalFileFromPalette: () => void;
  onInsertMentionTrigger: () => void;
  onInsertCommandTriggerFromPalette: () => void;
  onRemoveLocalFileAttachment: (path: string) => void;
  onComposerPaste: (event: ReactClipboardEvent<HTMLTextAreaElement>) => void;
  onComposerDragOver: (event: ReactDragEvent<HTMLElement>) => void;
  onComposerDrop: (event: ReactDragEvent<HTMLElement>) => void;
};

type BoundComposerSurfaceLayoutProps = Pick<
  ComposerSurfaceProps,
  | "layoutMode"
  | "surfaceAppearance"
  | "surfaceElementRef"
  | "contentLayerRef"
  | "morphPhase"
  | "morphExpandedWidthPx"
  | "contentInert"
  | "onAdaptiveShapeChange"
  | "disableModelPickerShortcut"
  | "onBeforeModelPickerShortcutOpen"
>;

export type BoundComposerSurfaceProps = BoundComposerSurfaceLayoutProps & {
  runtime: DesktopRuntime;
  snapshot: DesktopSnapshot | null;
  dock: BoundComposerDockBindings;
  paneSessionId?: string;
  useIsolatedPaneWorkspace?: boolean;
  activeSessionReadOnly: boolean;
  useTranslucency: boolean;
  richInputRef: RefObject<ComposerRichInputHandle | null>;
};

/**
 * Wires shared DesktopRuntime, DesktopSnapshot, and pane composer callbacks into
 * `<ComposerSurface>` so docked and fullscreen floating composers keep identical behavior
 * while retaining separate layout/morph shells.
 */
export function buildBoundComposerSurfaceProps({
  runtime,
  snapshot,
  dock,
  paneSessionId,
  useIsolatedPaneWorkspace = false,
  activeSessionReadOnly,
  useTranslucency,
  richInputRef,
  ...layoutProps
}: BoundComposerSurfaceProps): ComposerSurfaceProps {
  const switchModel = (ref: Parameters<DesktopRuntime["setActiveModel"]>[0]) => {
    if (useIsolatedPaneWorkspace && paneSessionId) {
      void runtime.switchPaneModel(paneSessionId, ref);
      return;
    }
    runtime.setActiveModel(ref);
  };

  return {
    ...layoutProps,
    segments: dock.composerSegments,
    onSegmentsChange: dock.onComposerSegmentsChange,
    onSubmit: dock.onSubmitComposerMessage,
    browserElementAttachments: dock.composerBrowserElementAttachments,
    onElementAttachmentsChange: dock.onComposerBrowserElementAttachmentsChange,
    onAbort: () => {
      void runtime.abortConversation(
        useIsolatedPaneWorkspace && paneSessionId ? { sessionId: paneSessionId } : undefined,
      );
    },
    placeholder: dock.composerPlaceholder,
    agentModeChipPlaceholder: dock.composerAgentModeChipPlaceholder,
    localFileAttachments: dock.composerLocalFileAttachments,
    models: runtime.pickerModels,
    modelsLoaded: runtime.providerInstancesLoaded,
    providers: runtime.pickerProviders,
    providerCatalog: runtime.pickerProviderCatalog,
    activeModel: snapshot?.config.activeModel ?? runtime.settings.activeModel,
    lastInputTokens: snapshot?.conversation.lastInputTokens,
    agentMode: runtime.settings.agentMode,
    loopEnabled: snapshot?.conversation.loopEnabled === true,
    onModelSelect: switchModel,
    onModelEffortSelect: (ref, effort) => {
      const currentActive = snapshot?.config.activeModel ?? runtime.settings.activeModel;
      void runtime.setModelEffort(ref, effort).then((ok) => {
        if (!ok || modelRefsEqual(currentActive, ref)) {
          return;
        }
        switchModel(ref);
      });
    },
    onModelModeSelect: (ref, mode) => {
      const currentActive = snapshot?.config.activeModel ?? runtime.settings.activeModel;
      void runtime.setModelMode(ref, mode).then((ok) => {
        if (!ok || modelRefsEqual(currentActive, ref)) {
          return;
        }
        switchModel(ref);
      });
    },
    onModelThinkingEnabledSelect: runtime.setModelThinkingEnabled,
    onModelServiceTierSelect: runtime.setModelServiceTier,
    onAgentModeChange: dock.onComposerAgentModeChange,
    onLoopEnabledChange: (enabled) => {
      void runtime.setLoopEnabled(
        enabled,
        useIsolatedPaneWorkspace && paneSessionId ? paneSessionId : undefined,
      );
    },
    richInputRef,
    onKeyDown: dock.onComposerKeyDown,
    onSelectionChange: (selectionStart) => {
      if (selectionStart !== null) {
        dock.onComposerCursorCodeUnitsChange(selectionStart);
      }
    },
    canSend: dock.composerCanSend,
    hasComposerPayload: dock.composerHasPayload,
    canAbort: dock.conversationInterruptible,
    busy: dock.composerBusy,
    agentModeChipDismissed: runtime.agentModeChipDismissed,
    onAgentModeChipDismissChange: runtime.setAgentModeChipDismissed,
    readOnly: activeSessionReadOnly,
    showAddContextButton: true,
    canPickLocalFile: runtime.hostKind === "electron",
    onPickLocalFile: dock.onPickLocalFileFromPalette,
    onInsertMentionTrigger: dock.onInsertMentionTrigger,
    onInsertCommandTrigger: dock.onInsertCommandTriggerFromPalette,
    onRemoveLocalFileAttachment: dock.onRemoveLocalFileAttachment,
    onPaste: dock.onComposerPaste,
    onDragOver: dock.onComposerDragOver,
    onDrop: dock.onComposerDrop,
    saveLocalImageAs: runtime.saveLocalImageAs,
    useTranslucency,
  };
}

export function BoundComposerSurface(props: BoundComposerSurfaceProps) {
  return <ComposerSurface {...buildBoundComposerSurfaceProps(props)} />;
}
