import { LoaderCircle } from "@spiritagent/icons/loader-circle";
import { Square } from "@spiritagent/icons/square";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent as ReactClipboardEvent,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
} from "react";

import { ArrowUp } from "lucide-react";

import { ComposerAbortShortcutKbd, ComposerSendEnterKbd } from "./composer-shortcut-kbds.js";
import {
  ComposerLocalFileStrip,
  type ComposerLocalFileAttachmentView,
} from "./composer-local-file-strip.js";
import { ComposerSuggestionMenu } from "./composer-suggestion-menu.js";
import type { ComposerSuggestionMenuState } from "./suggestion-navigation.js";
import { ComposerAddContextMenu } from "./composer-add-context-menu.js";
import {
  ComposerRichInput,
  type ComposerRichInputHandle,
  type ComposerPrediction,
  type RichSegment,
} from "./composer-rich-input.js";
import {
  ModelPickerMenu,
  type ModelPickerShortcutTarget,
} from "../model-picker/model-picker-menu.js";
import { Button } from "../button.js";
import type { SaveLocalImageAs } from "./types.js";
import { Tooltip, TooltipContent, TooltipTrigger } from "../tooltip.js";
import { ComposerLabelsProvider, useComposerLabels } from "./labels.js";
import { modelRefsEqual } from "../model-picker/model-ref.js";
import { selectedModelEffort } from "../model-picker/model-picker-controls.js";
import type { BrowserElementAttachment } from "./browser-element-attachment.js";
import {
  DESKTOP_COMPOSER_GHOST_HOVER,
  DESKTOP_ELEVATION_SHADOW_SM,
  instantHoverMotionClass,
} from "../chrome.js";
import {
  DESKTOP_COMPOSER_SURFACE_EDGE,
  desktopComposerSurfaceBackdropClass,
  desktopFloatingComposerSurfaceBackdropClass,
} from "../chrome.js";
import { cn } from "../cn.js";
import {
  ADAPTIVE_PILL_EDITOR_HORIZONTAL_PADDING_PX,
  hasAnyVisibleComposerSegment,
  hasExplicitMultilineSegments,
  measureComposerEditorLineHeightPx,
  measureComposerEditorLineMetrics,
  resolveAdaptivePillMultiline,
} from "./composer-pill-multiline.js";
import { segmentsToPlainText } from "./composer-segment-model.js";
import type {
  ModelEffortSelection,
  ModelServiceTier,
  ModelPickerModelProfile,
  ModelRef,
  ModelCatalogHint,
  ProviderEntryMeta,
  ProviderPickerCatalogRow,
} from "../model-picker/types.js";

function isComposerChromeInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  return Boolean(
    target.closest(
      'button, a, input, textarea, select, [contenteditable="true"], [role="button"], [role="combobox"], [role="menuitem"], [role="option"], [data-composer-chrome-static]',
    ),
  );
}

export type ComposerMorphPhase = "expanded" | "collapsing" | "collapsed" | "expanding";

export type ComposerSurfaceProps = {
  suggestionMenu?: ComposerSuggestionMenuState;
  segments: readonly RichSegment[];
  onSegmentsChange(segments: RichSegment[]): void;
  localFileAttachments: readonly ComposerLocalFileAttachmentView[];
  placeholder: string;
  prediction?: ComposerPrediction;
  models: readonly ModelPickerModelProfile[];
  modelsLoaded?: boolean;
  catalogHints?: readonly ModelCatalogHint[];
  providers?: readonly ProviderEntryMeta[];
  providerCatalog?: readonly ProviderPickerCatalogRow[];
  activeModel: ModelRef;
  /** Last upstream-measured conversation input tokens; absent means unknown. */
  lastInputTokens?: number;
  canSend: boolean;
  hasComposerPayload?: boolean;
  canAbort?: boolean;
  busy: boolean;
  readOnly?: boolean;
  onSubmit(): void;
  onAbort?(): void;
  onModelSelect(ref: ModelRef): void;
  onModelEffortSelect(ref: ModelRef, effort: ModelEffortSelection): void;
  onModelModeSelect?(ref: ModelRef, mode: string | undefined): void;
  onModelThinkingEnabledSelect?(
    ref: ModelRef,
    enabled: boolean | undefined,
  ): void | Promise<boolean>;
  onModelServiceTierSelect?(
    ref: ModelRef,
    serviceTier: ModelServiceTier | undefined,
  ): void | Promise<boolean>;
  richInputRef?: RefObject<ComposerRichInputHandle | null>;
  /** Host-injected extra Lexical plugins (e.g. Desktop's Edit-menu command bridge). */
  extraPlugins?: ReactNode;
  onKeyDown?(event: ReactKeyboardEvent<HTMLTextAreaElement>): void;
  onSelectionChange?(selectionStart: number | null): void;
  showAddContextButton?: boolean;
  canPickLocalFile?: boolean;
  onPickLocalFile?(): void | Promise<void>;
  onInsertMentionTrigger?(): void;
  onInsertActionTrigger?(): void;
  onRemoveLocalFileAttachment?(path: string): void;
  onPaste?(event: ReactClipboardEvent<HTMLTextAreaElement>): void;
  onDragOver?(event: ReactDragEvent<HTMLElement>): void;
  onDrop?(event: ReactDragEvent<HTMLElement>): void;
  browserElementAttachments?: readonly BrowserElementAttachment[];
  onElementAttachmentsChange?(attachments: BrowserElementAttachment[]): void;
  saveLocalImageAs?: SaveLocalImageAs;
  /** Global-shortcut wiring for the model picker (Desktop Cmd+/ bridge); absent = no registration. */
  modelPickerShortcutTarget?: ModelPickerShortcutTarget;
  /** With translucency enabled, the input box uses a solid background to avoid scrolling messages showing through the CSS blur */
  useTranslucency?: boolean;
  /**
   * `"adaptive-pill"` starts as a compact single-line pill with the model picker positioned
   * immediately left of the send button, and snaps without animation to the multiline rounded-2xl
   * layout once content exceeds a single line (or local attachments are present).
   */
  layoutMode?: "default" | "adaptive-pill";
  /**
   * `"floating-frosted"` keeps CSS backdrop blur active even under All-mode translucency for
   * surfaces floating directly over unclipped scrollable content.
   */
  surfaceAppearance?: "default" | "floating-frosted";
  /** Reports shape transitions (`"pill"` | `"multiline"`) when `layoutMode="adaptive-pill"`. */
  onAdaptiveShapeChange?(shape: "pill" | "multiline"): void;
  /** Optional ref to the outer glass shell `[data-spirit-surface="composer-surface"]`. */
  surfaceElementRef?: RefObject<HTMLDivElement | null>;
  /** Optional ref to the inner content layer (for measuring target expanded height during morphs). */
  contentLayerRef?: RefObject<HTMLDivElement | null>;
  /** Morph lifecycle phase for floating Liquid Glass collapse/expand (defaults to `"expanded"`). */
  morphPhase?: ComposerMorphPhase;
  /** Locks the inner content layer to this expanded width (px) while morphing/collapsed to prevent text reflow. */
  morphExpandedWidthPx?: number | null;
  /** Marks inner interactive controls inert while collapsed/collapsing so Tab stops only on the indicator bar. */
  contentInert?: boolean;
};

export function ComposerSurface({
  suggestionMenu,
  segments,
  onSegmentsChange,
  localFileAttachments,
  placeholder,
  prediction,
  models,
  modelsLoaded,
  catalogHints,
  providers,
  providerCatalog,
  activeModel,
  lastInputTokens,
  canSend,
  hasComposerPayload,
  canAbort = false,
  busy,
  readOnly = false,
  onSubmit,
  onAbort,
  onModelSelect,
  onModelEffortSelect,
  onModelModeSelect,
  onModelThinkingEnabledSelect,
  onModelServiceTierSelect,
  richInputRef,
  extraPlugins,
  onKeyDown,
  onSelectionChange,
  showAddContextButton = false,
  canPickLocalFile = false,
  onPickLocalFile,
  onInsertMentionTrigger,
  onInsertActionTrigger,
  onRemoveLocalFileAttachment,
  onPaste,
  onDragOver,
  onDrop,
  browserElementAttachments,
  onElementAttachmentsChange,
  saveLocalImageAs,
  modelPickerShortcutTarget,
  useTranslucency = false,
  layoutMode = "default",
  surfaceAppearance = "default",
  onAdaptiveShapeChange,
  surfaceElementRef,
  contentLayerRef,
  morphPhase = "expanded",
  morphExpandedWidthPx = null,
  contentInert = false,
}: ComposerSurfaceProps) {
  const labels = useComposerLabels();
  const menuId = useId();
  const [dragOver, setDragOver] = useState(false);
  useEffect(() => {
    if (!dragOver) {
      return;
    }
    // A cancelled drag can end at its source without a final leave on this surface.
    const clear = () => setDragOver(false);
    document.addEventListener("dragend", clear, true);
    return () => document.removeEventListener("dragend", clear, true);
  }, [dragOver]);
  const adaptivePillEnabled = layoutMode === "adaptive-pill";
  const isMorphingOrCollapsed = morphPhase !== "expanded";
  const surfaceRef = useRef<HTMLDivElement>(null);
  const setSurfaceRef = useCallback(
    (node: HTMLDivElement | null) => {
      surfaceRef.current = node;
      if (surfaceElementRef) {
        surfaceElementRef.current = node;
      }
    },
    [surfaceElementRef],
  );
  const addContextMeasureRef = useRef<HTMLDivElement>(null);
  const modelPickerMeasureRef = useRef<HTMLDivElement>(null);
  const actionButtonMeasureRef = useRef<HTMLDivElement>(null);
  const [editorElement, setEditorElement] = useState<HTMLDivElement | null>(null);
  const handleContentEditableElementChange = useCallback((element: HTMLDivElement | null) => {
    setEditorElement(element);
  }, []);
  const [softWrapState, setSoftWrapState] = useState<{
    multiline: boolean;
    hasLiveDomText: boolean;
  }>({ multiline: false, hasLiveDomText: false });
  const softWrapStateRef = useRef(softWrapState);
  useLayoutEffect(() => {
    softWrapStateRef.current = softWrapState;
  }, [softWrapState]);
  const localFileAttachmentCount = localFileAttachments.length;
  const explicitMultiline = localFileAttachmentCount > 0 || hasExplicitMultilineSegments(segments);
  const explicitEmpty = localFileAttachmentCount === 0 && !hasAnyVisibleComposerSegment(segments);

  // Cache chrome widths and computed line height across keystrokes; invalidated on resize.
  const cachedLineHeightRef = useRef<number | null>(null);
  const chromeWidthsRef = useRef<{
    surface: number | null;
    addContext: number | null;
    modelPicker: number | null;
    actionButton: number | null;
  }>({ surface: null, addContext: null, modelPicker: null, actionButton: null });

  const evaluateAdaptiveMultiline = useCallback(() => {
    if (!adaptivePillEnabled || isMorphingOrCollapsed || explicitMultiline) {
      return;
    }
    const editorEl = editorElement;
    const hasLiveDomText = Boolean(editorEl?.textContent && editorEl.textContent.length > 0);
    if (explicitEmpty && !hasLiveDomText) {
      setSoftWrapState((current) =>
        !current.multiline && !current.hasLiveDomText
          ? current
          : { multiline: false, hasLiveDomText: false },
      );
      return;
    }

    const currentlyMultiline = softWrapStateRef.current.multiline;
    if (editorEl && cachedLineHeightRef.current === null) {
      cachedLineHeightRef.current = measureComposerEditorLineHeightPx(editorEl);
    }
    const domMetrics = measureComposerEditorLineMetrics(editorEl, {
      measureSingleLineWidth: currentlyMultiline,
      cachedLineHeightPx: cachedLineHeightRef.current,
    });
    const effectiveSegments: readonly RichSegment[] =
      explicitEmpty && hasLiveDomText
        ? [{ kind: "text", value: editorEl?.textContent ?? "" }]
        : segments;

    let singleLineAvailableContentWidthPx: number | null = null;
    if (currentlyMultiline && !domMetrics.editorMultiline) {
      const surfaceWidth = chromeWidthsRef.current.surface ?? surfaceRef.current?.clientWidth ?? 0;
      if (surfaceWidth > 0) {
        chromeWidthsRef.current.surface = surfaceWidth;
        const addContextWidth = showAddContextButton
          ? (chromeWidthsRef.current.addContext ??
            (chromeWidthsRef.current.addContext =
              addContextMeasureRef.current?.getBoundingClientRect().width ?? 28))
          : 0;
        const modelPickerWidth =
          chromeWidthsRef.current.modelPicker ??
          (chromeWidthsRef.current.modelPicker =
            modelPickerMeasureRef.current?.getBoundingClientRect().width ?? 0);
        const actionButtonWidth =
          chromeWidthsRef.current.actionButton ??
          (chromeWidthsRef.current.actionButton =
            actionButtonMeasureRef.current?.getBoundingClientRect().width ?? 28);
        // Pill outer horizontal padding + explicit column margins:
        // with +: p-1.5 (12px) + ml-1 (4px) + ml-1 (4px) = 20px;
        // without +: pl-3 pr-1.5 (18px) + ml-1 (4px) + ml-1 (4px) = 26px.
        const pillChromeHorizontalOverheadPx = showAddContextButton ? 20 : 26;
        singleLineAvailableContentWidthPx =
          surfaceWidth -
          pillChromeHorizontalOverheadPx -
          addContextWidth -
          modelPickerWidth -
          actionButtonWidth -
          ADAPTIVE_PILL_EDITOR_HORIZONTAL_PADDING_PX;
      }
    }

    setSoftWrapState((current) => {
      const nextMultiline = resolveAdaptivePillMultiline({
        segments: effectiveSegments,
        localFileAttachmentCount,
        currentlyMultiline: current.multiline,
        editorMultiline: domMetrics.editorMultiline,
        singleLineContentWidthPx: domMetrics.singleLineContentWidthPx,
        singleLineAvailableContentWidthPx,
      });
      if (current.multiline === nextMultiline && current.hasLiveDomText === hasLiveDomText) {
        return current;
      }
      return { multiline: nextMultiline, hasLiveDomText };
    });
  }, [
    adaptivePillEnabled,
    editorElement,
    explicitEmpty,
    explicitMultiline,
    isMorphingOrCollapsed,
    localFileAttachmentCount,
    segments,
    showAddContextButton,
  ]);

  const evaluateAdaptiveMultilineRef = useRef(evaluateAdaptiveMultiline);
  useLayoutEffect(() => {
    evaluateAdaptiveMultilineRef.current = evaluateAdaptiveMultiline;
  }, [evaluateAdaptiveMultiline]);

  useLayoutEffect(() => {
    chromeWidthsRef.current.addContext = showAddContextButton ? null : 0;
  }, [showAddContextButton]);

  useLayoutEffect(() => {
    if (!adaptivePillEnabled || !editorElement) {
      return;
    }
    cachedLineHeightRef.current = null;
    chromeWidthsRef.current = {
      surface: null,
      addContext: null,
      modelPicker: null,
      actionButton: null,
    };

    let rafId: number | null = null;
    const scheduleEvaluate = () => {
      if (rafId !== null) {
        return;
      }
      rafId = requestAnimationFrame(() => {
        rafId = null;
        evaluateAdaptiveMultilineRef.current();
      });
    };

    const resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const width = entry.borderBoxSize?.[0]?.inlineSize ?? entry.contentRect.width;
        if (entry.target === surfaceRef.current && width > 0) {
          chromeWidthsRef.current.surface = width;
        } else if (entry.target === modelPickerMeasureRef.current) {
          chromeWidthsRef.current.modelPicker = width;
        } else if (entry.target === addContextMeasureRef.current) {
          chromeWidthsRef.current.addContext = width;
        } else if (entry.target === actionButtonMeasureRef.current) {
          chromeWidthsRef.current.actionButton = width;
        } else if (entry.target === editorElement) {
          cachedLineHeightRef.current = null;
        }
      }
      scheduleEvaluate();
    });
    resizeObserver.observe(editorElement);
    if (surfaceRef.current) {
      resizeObserver.observe(surfaceRef.current);
    }
    if (modelPickerMeasureRef.current) {
      resizeObserver.observe(modelPickerMeasureRef.current);
    }
    if (addContextMeasureRef.current) {
      resizeObserver.observe(addContextMeasureRef.current);
    }
    if (actionButtonMeasureRef.current) {
      resizeObserver.observe(actionButtonMeasureRef.current);
    }
    const mutationObserver = new MutationObserver(() => {
      scheduleEvaluate();
    });
    mutationObserver.observe(editorElement, {
      subtree: true,
      childList: true,
      characterData: true,
    });
    return () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
      }
      resizeObserver.disconnect();
      mutationObserver.disconnect();
    };
  }, [adaptivePillEnabled, editorElement]);

  const prevExplicitMultilineRef = useRef(explicitMultiline);
  useLayoutEffect(() => {
    const wasExplicitMultiline = prevExplicitMultilineRef.current;
    prevExplicitMultilineRef.current = explicitMultiline;
    if (adaptivePillEnabled && wasExplicitMultiline && !explicitMultiline) {
      evaluateAdaptiveMultilineRef.current();
    }
  }, [adaptivePillEnabled, explicitMultiline]);

  const effectiveMultiline =
    !adaptivePillEnabled ||
    Boolean(prediction) ||
    explicitMultiline ||
    (softWrapState.multiline && (!explicitEmpty || softWrapState.hasLiveDomText));
  const isSingleLinePill = adaptivePillEnabled && !effectiveMultiline;

  useLayoutEffect(() => {
    if (!adaptivePillEnabled || !onAdaptiveShapeChange) {
      return;
    }
    onAdaptiveShapeChange(isSingleLinePill ? "pill" : "multiline");
  }, [adaptivePillEnabled, isSingleLinePill, onAdaptiveShapeChange]);

  const activeModelProfile = useMemo(
    () => models.find((model) => modelRefsEqual(model.ref, activeModel)),
    [activeModel, models],
  );

  const focusRichInput = () => {
    if (!readOnly) {
      richInputRef?.current?.focus();
    }
  };

  const handleComposerChromeMouseDown = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (readOnly || isComposerChromeInteractiveTarget(event.target)) {
      return;
    }
    event.preventDefault();
    focusRichInput();
  };

  const handleSurfaceDragOver = (event: ReactDragEvent<HTMLDivElement>) => {
    onDragOver?.(event);
    if (event.defaultPrevented) {
      setDragOver(true);
    }
  };

  const handleSurfaceDragLeave = (event: ReactDragEvent<HTMLDivElement>) => {
    const related = event.relatedTarget;
    if (related instanceof Node && event.currentTarget.contains(related)) {
      return;
    }
    setDragOver(false);
  };

  const handleSurfaceDrop = (event: ReactDragEvent<HTMLDivElement>) => {
    setDragOver(false);
    onDrop?.(event);
  };

  const surfaceBackdropClass =
    surfaceAppearance === "floating-frosted"
      ? desktopFloatingComposerSurfaceBackdropClass(useTranslucency)
      : desktopComposerSurfaceBackdropClass(useTranslucency);

  const actionButtonNode = (() => {
    const resolvedHasComposerPayload =
      hasComposerPayload ??
      (segmentsToPlainText([...segments]).trim().length > 0 || localFileAttachments.length > 0);
    const showAbortButton = canAbort && Boolean(onAbort) && !resolvedHasComposerPayload;
    const showEnqueueWhileBusy = canAbort && resolvedHasComposerPayload;
    const sendDisabled = showAbortButton ? false : !canSend || (busy && !canAbort);
    const actionAriaLabel = showAbortButton
      ? labels.abort
      : showEnqueueWhileBusy
        ? labels.enqueueWhileBusy
        : labels.send;
    const actionButton = (
      <Button
        type="button"
        size="icon-sm"
        shape="pill"
        className={cn(
          "shrink-0 shadow-none",
          instantHoverMotionClass,
          sendDisabled && "disabled:pointer-events-auto",
        )}
        onClick={showAbortButton ? onAbort : onSubmit}
        disabled={sendDisabled}
        aria-label={actionAriaLabel}
      >
        {showAbortButton ? (
          <Square className="size-3.5" strokeWidth={1.75} aria-hidden />
        ) : showEnqueueWhileBusy || !busy ? (
          <ArrowUp className="size-3.5" strokeWidth={1.75} aria-hidden />
        ) : (
          <LoaderCircle className="size-3 animate-spin" strokeWidth={1.75} />
        )}
      </Button>
    );

    if (sendDisabled) {
      return actionButton;
    }

    return (
      <Tooltip delayDuration={300} disableHoverableContent>
        <TooltipTrigger asChild>{actionButton}</TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {() => (
            <ComposerLabelsProvider value={labels}>
              {showAbortButton ? (
                <>
                  {labels.abort} <ComposerAbortShortcutKbd />
                </>
              ) : showEnqueueWhileBusy ? (
                labels.enqueueWhileBusy
              ) : (
                <>
                  {labels.send} <ComposerSendEnterKbd />
                </>
              )}
            </ComposerLabelsProvider>
          )}
        </TooltipContent>
      </Tooltip>
    );
  })();

  const handleRichInputElementAttachmentsChange = useCallback(
    (atts: BrowserElementAttachment[]) => {
      onElementAttachmentsChange?.(atts);
    },
    [onElementAttachmentsChange],
  );

  // Lexical's contenteditable surface emits HTMLDivElement events while the shared composer props accept HTMLTextAreaElement events.
  const handleRichInputPaste = useCallback(
    (e: ReactClipboardEvent<HTMLDivElement>) => {
      onPaste?.(e as unknown as ReactClipboardEvent<HTMLTextAreaElement>);
    },
    [onPaste],
  );

  const handleRichInputKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLDivElement>) => {
      onKeyDown?.(e as unknown as ReactKeyboardEvent<HTMLTextAreaElement>);
      const plainEnter =
        e.key === "Enter" &&
        !e.shiftKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !e.nativeEvent.isComposing &&
        e.nativeEvent.keyCode !== 229;
      // When a slash/file suggestion already preventDefault'ed, submission must not proceed
      if (plainEnter) {
        if (e.defaultPrevented) {
          return;
        }
        e.preventDefault();
        if (canSend) onSubmit();
        return;
      }
      if (e.defaultPrevented) return;
    },
    [canSend, onKeyDown, onSubmit],
  );

  const richInputElement = (
    <ComposerRichInput
      ref={richInputRef}
      suggestionListId={suggestionMenu ? menuId : undefined}
      suggestionMenu={suggestionMenu}
      segments={segments}
      onSegmentsChange={onSegmentsChange}
      elementAttachments={browserElementAttachments}
      placeholder={placeholder}
      prediction={prediction}
      readOnly={readOnly}
      extraPlugins={extraPlugins}
      compactSingleLine={isSingleLinePill}
      onContentEditableElementChange={
        adaptivePillEnabled ? handleContentEditableElementChange : undefined
      }
      onElementAttachmentsChange={handleRichInputElementAttachmentsChange}
      onPaste={handleRichInputPaste}
      onKeyDown={handleRichInputKeyDown}
      onSelectionChange={onSelectionChange}
    />
  );

  const addContextNode = showAddContextButton ? (
    <ComposerAddContextMenu
      disabled={readOnly}
      canPickLocalFile={canPickLocalFile}
      onPickLocalFile={() => onPickLocalFile?.()}
      onInsertMention={() => onInsertMentionTrigger?.()}
      onInsertAction={() => onInsertActionTrigger?.()}
    />
  ) : null;

  const modelPickerNode = (
    <ModelPickerMenu
      models={models}
      modelsLoaded={modelsLoaded}
      catalogHints={catalogHints}
      providers={providers}
      providerCatalog={providerCatalog}
      activeModelRef={activeModel}
      activeEffort={activeModelProfile ? selectedModelEffort(activeModelProfile) : undefined}
      lastInputTokens={lastInputTokens}
      disabled={readOnly}
      onModelSelect={onModelSelect}
      onModelEffortSelect={onModelEffortSelect}
      onModelModeSelect={onModelModeSelect}
      onModelThinkingEnabledSelect={onModelThinkingEnabledSelect}
      onModelServiceTierSelect={onModelServiceTierSelect}
      shortcutTarget={modelPickerShortcutTarget}
      triggerClassName={DESKTOP_COMPOSER_GHOST_HOVER}
      menuContentClassName="z-[100]"
    />
  );

  const contentLayerLockedStyle =
    isMorphingOrCollapsed && morphExpandedWidthPx && morphExpandedWidthPx > 0
      ? { width: `${morphExpandedWidthPx}px` }
      : undefined;

  const shape = isSingleLinePill ? "rounded-[20px]" : "rounded-2xl";
  const surface = (
    <div
      ref={setSurfaceRef}
      data-spirit-surface="composer-surface"
      data-composer-shape={isSingleLinePill ? "pill" : "multiline"}
      data-morph-phase={morphPhase}
      className={cn(
        "relative w-full overflow-hidden focus-within:ring-0",
        shape,
        DESKTOP_COMPOSER_SURFACE_EDGE,
        DESKTOP_ELEVATION_SHADOW_SM,
        dragOver && "border-ring/40 dark:border-white/12",
        surfaceBackdropClass,
      )}
      onDragOver={handleSurfaceDragOver}
      onDragLeave={handleSurfaceDragLeave}
      onDrop={handleSurfaceDrop}
    >
      <div
        ref={contentLayerRef}
        data-composer-content-layer=""
        aria-hidden={contentInert || undefined}
        inert={contentInert}
        style={contentLayerLockedStyle}
        className={cn(
          isMorphingOrCollapsed && morphExpandedWidthPx
            ? "relative start-1/2 -translate-x-1/2 rtl:translate-x-1/2"
            : "w-full",
        )}
      >
        {localFileAttachments.length > 0 ? (
          <div className="cursor-text" onMouseDown={handleComposerChromeMouseDown}>
            <ComposerLocalFileStrip
              attachments={localFileAttachments}
              onRemove={(path) => onRemoveLocalFileAttachment?.(path)}
              saveLocalImageAs={saveLocalImageAs}
            />
          </div>
        ) : null}
        {adaptivePillEnabled ? (
          // Single CSS Grid container keeps ComposerRichInput mounted and stationary at child index 1
          // across both pill <-> multiline transitions (preserves focus, caret, and IME composition).
          // Rendering the Add Context button in the leading slot for pill mode and the trailing slot
          // for multiline mode keeps native DOM / Tab order aligned with visual order without tabIndex > 0.
          <div
            className={cn(
              "grid cursor-text items-center",
              isSingleLinePill
                ? showAddContextButton
                  ? "grid-cols-[auto_minmax(0,1fr)_auto_auto] p-1.5"
                  : "grid-cols-[minmax(0,1fr)_auto_auto] py-1.5 pe-1.5 ps-3"
                : showAddContextButton
                  ? "grid-cols-[auto_minmax(0,1fr)_auto]"
                  : "grid-cols-[minmax(0,1fr)_auto]",
            )}
            onMouseDown={handleComposerChromeMouseDown}
          >
            {showAddContextButton && isSingleLinePill ? (
              <div className="col-start-1 row-start-1 shrink-0">
                <div ref={addContextMeasureRef} className="shrink-0">
                  {addContextNode}
                </div>
              </div>
            ) : null}
            <div
              className={cn(
                "min-w-0",
                isSingleLinePill
                  ? showAddContextButton
                    ? "col-start-2 row-start-1"
                    : "col-start-1 row-start-1"
                  : "col-span-full row-start-1",
              )}
            >
              {richInputElement}
            </div>
            {showAddContextButton && !isSingleLinePill ? (
              <div className="col-start-1 row-start-2 shrink-0 pt-0.5 pb-2 ps-1.5">
                <div ref={addContextMeasureRef} className="shrink-0">
                  {addContextNode}
                </div>
              </div>
            ) : null}
            <div
              className={cn(
                "min-w-0",
                isSingleLinePill
                  ? showAddContextButton
                    ? "col-start-3 row-start-1 ms-1 max-w-[13rem] justify-self-end"
                    : "col-start-2 row-start-1 ms-1 max-w-[13rem] justify-self-end"
                  : showAddContextButton
                    ? "col-start-2 row-start-2 max-w-full justify-self-start pt-0.5 pb-2"
                    : "col-start-1 row-start-2 max-w-full justify-self-start pt-0.5 pb-2 ps-1.5",
              )}
            >
              <div ref={modelPickerMeasureRef} className="min-w-0 max-w-full">
                {modelPickerNode}
              </div>
            </div>
            <div
              className={cn(
                "shrink-0 justify-self-end",
                isSingleLinePill
                  ? showAddContextButton
                    ? "col-start-4 row-start-1 ms-1"
                    : "col-start-3 row-start-1 ms-1"
                  : showAddContextButton
                    ? "col-start-3 row-start-2 pt-0.5 pe-2 pb-2 ps-2"
                    : "col-start-2 row-start-2 pt-0.5 pe-2 pb-2 ps-2",
              )}
            >
              <div ref={actionButtonMeasureRef} className="shrink-0">
                {actionButtonNode}
              </div>
            </div>
          </div>
        ) : (
          <>
            {richInputElement}
            {/* Optical insets: pl-1.5 + the 28px add-context button's 7px internal icon inset lands the
                + glyph exactly on the input text edge (px-3); pr-2 evens the send circle's right
                gap with the bar's bottom gap (pb-2). */}
            <div
              className="cursor-text pt-0.5 pe-2 pb-2 ps-1.5"
              onMouseDown={handleComposerChromeMouseDown}
            >
              <div className="flex w-full max-w-full items-center justify-between gap-2">
                {/* Do NOT use a negative margin on the trigger: this flex chain is content-sized,
                    so a negative margin shrinks every ancestor's max-content and the model name
                    ends up truncated by exactly the margin amount. */}
                <div className="flex min-w-0 flex-1 items-center">
                  {showAddContextButton ? <div className="shrink-0">{addContextNode}</div> : null}
                  {modelPickerNode}
                </div>
                {actionButtonNode}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );

  return (
    <div className="relative w-full min-w-0">
      {surface}
      {suggestionMenu && (
        <ComposerSuggestionMenu
          key={`${suggestionMenu.onBack ? "nested" : "root"}:${suggestionMenu.query}`}
          id={menuId}
          rootRef={surfaceRef}
          menu={suggestionMenu}
          className={cn(
            shape,
            DESKTOP_COMPOSER_SURFACE_EDGE,
            DESKTOP_ELEVATION_SHADOW_SM,
            desktopFloatingComposerSurfaceBackdropClass(useTranslucency),
          )}
        />
      )}
    </div>
  );
}
