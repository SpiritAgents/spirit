import { pickerModelsForThread } from "@/lib/provider-model-profiles";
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
  RichSegment,
} from "@spiritagent/ui/composer";
import { modelRefsEqual } from "@spiritagent/ui/model-picker";

import { ComposerSurface, type ComposerSurfaceProps } from "@/components/composer/composer-surface";
import { useComposerPrediction } from "@/hooks/composer/use-composer-prediction";
import { resolveComposerDirectMedia } from "@/lib/composer-direct-media";
import type { DesktopRuntime } from "@/hooks/useDesktopRuntime";

export type BoundComposerDockBindings = {
  composerSegments: readonly RichSegment[];
  onComposerSegmentsChange: (segments: RichSegment[]) => void;
  onSubmitComposerMessage: () => void;
  composerBrowserElementAttachments: BrowserElementAttachment[];
  onComposerBrowserElementAttachmentsChange: (attachments: BrowserElementAttachment[]) => void;
  composerPlaceholder: string;
  composerLocalFileAttachments: ComposerLocalFileAttachmentView[];
  onComposerKeyDown: (event: ReactKeyboardEvent<HTMLTextAreaElement>) => void;
  onComposerCursorCodeUnitsChange: (selectionStart: number) => void;
  composerCanSend: boolean;
  composerHasPayload: boolean;
  conversationInterruptible: boolean;
  composerBusy: boolean;
  onPickLocalFileFromPalette: () => void;
  onInsertMentionTrigger: () => void;
  onInsertActionTrigger: () => void;
  onRemoveLocalFileAttachment: (path: string) => void;
  onComposerPaste: (event: ReactClipboardEvent<HTMLTextAreaElement>) => void;
  onComposerDragOver: (event: ReactDragEvent<HTMLElement>) => void;
  onComposerDrop: (event: ReactDragEvent<HTMLElement>) => void;
};

type BoundComposerSurfaceLayoutProps = Pick<
  ComposerSurfaceProps,
  | "suggestionMenu"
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
    localFileAttachments: dock.composerLocalFileAttachments,
    models: pickerModelsForThread(runtime.pickerModels, snapshot?.conversation.threadModel),
    modelsLoaded: runtime.providerInstancesLoaded,
    providers: runtime.pickerProviders,
    providerCatalog: runtime.pickerProviderCatalog,
    activeModel: snapshot?.config.activeModel ?? runtime.settings.activeModel,
    lastInputTokens: snapshot?.conversation.lastInputTokens,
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
    readOnly: activeSessionReadOnly,
    showAddContextButton: true,
    canPickLocalFile: runtime.hostKind === "electron",
    onPickLocalFile: dock.onPickLocalFileFromPalette,
    onInsertMentionTrigger: dock.onInsertMentionTrigger,
    onInsertActionTrigger: dock.onInsertActionTrigger,
    onRemoveLocalFileAttachment: dock.onRemoveLocalFileAttachment,
    onPaste: dock.onComposerPaste,
    onDragOver: dock.onComposerDragOver,
    onDrop: dock.onComposerDrop,
    saveLocalImageAs: runtime.saveLocalImageAs,
    useTranslucency,
  };
}

export function BoundComposerSurface(props: BoundComposerSurfaceProps) {
  const { dock, snapshot, runtime, paneSessionId } = props;
  const sessionId = snapshot?.activeSession?.sessionId;
  const conversation = snapshot?.conversation;
  const eligible = Boolean(
    snapshot &&
    conversation?.messages.length &&
    (!paneSessionId || sessionId === paneSessionId) &&
    !props.contentInert &&
    !props.activeSessionReadOnly &&
    runtime.settings.composerPredictions !== false &&
    !snapshot.subagentViewer &&
    !conversation.pendingQuestions &&
    !conversation.pendingToolApproval &&
    !conversation.pendingMcpResources?.length &&
    !conversation.pendingImagePaths?.length &&
    !dock.composerBrowserElementAttachments.length &&
    !dock.composerLocalFileAttachments.length &&
    dock.composerSegments.every((segment) => segment.kind === "text" && !segment.value) &&
    !resolveComposerDirectMedia(snapshot.config.activeModel, runtime.providerInstances),
  );
  const prediction = useComposerPrediction(sessionId, eligible, conversation?.composerPrediction);
  return (
    <ComposerSurface
      {...buildBoundComposerSurfaceProps(props)}
      prediction={!conversation?.isBusy && !dock.composerBusy ? prediction : undefined}
    />
  );
}
