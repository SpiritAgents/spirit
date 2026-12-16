import {
  useCallback,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ComposerSurface,
  Doodle,
  segmentsToPlainText,
  type ComposerRichInputHandle,
  type RichSegment,
} from "@spiritagent/ui/composer";
import {
  deriveWorkspaceLabel,
  sameWorkspacePath,
} from "@spiritagent/ui/chrome/workspace-display-label";
import type {
  ModelCatalogHint,
  ModelEffortSelection,
  ModelPickerModelProfile,
  ModelRef,
} from "@spiritagent/ui/model-picker";
import { UiPreviewProviders } from "@/components/ui-preview-providers";
import { useTranslation } from "@/lib/desktop-preview-i18n";
import {
  buildRunningTool,
  buildSucceededTool,
  conversationMessageDomId,
  PreviewMessageCard,
  shouldCompactAfterPreviousMessage,
} from "@/components/conversation/preview-presentation";
import { EmptyStateWorkspaceSelector } from "@/components/empty-state-workspace-selector";
import { ScrollArea } from "@spiritagent/ui/scroll-area";
import type { Messages } from "@/i18n/messages";
import { useI18n } from "@/i18n/provider";
import {
  AGENT_PLAN_CREATE_PLAN_START_DELAY_MS,
  AGENT_PLAN_CREATE_PLAN_SUCCESS_DELAY_MS,
  AGENT_PLAN_DEMO_RESTART_DELAY_MS,
  AGENT_PLAN_DEMO_RESUME_AFTER_IDLE_MS,
  AGENT_PLAN_DEMO_START_DELAY_MS,
  AGENT_PLAN_IMAGE_TOOL_START_DELAY_MS,
  AGENT_PLAN_IMAGE_TOOL_SUCCESS_DELAY_MS,
  AGENT_PLAN_REVEAL_DELAY_MS,
  AGENT_PLAN_SEND_DELAY_MS,
  AGENT_PLAN_STREAM_CHAR_MS,
  AGENT_PLAN_ASSISTANT_STREAM_START_DELAY_MS,
  AGENT_PLAN_ASSISTANT_STREAM_SPEED_MS,
  AGENT_PLAN_THINKING_START_DELAY_MS,
  AGENT_PLAN_THINKING_STREAM_SPEED_MS,
  AGENT_PLAN_TYPE_SPEED_MS,
  buildAgentCreatePlanRunningTool,
  buildAgentCreatePlanSucceededTool,
  buildAgentImageRunningTool,
  buildAgentImageSucceededTool,
} from "@/lib/agent-plan-demo-script";
import type { BrowserElementAttachment } from "@spiritagent/ui/composer";
import {
  DESIGN_MODE_ASSISTANT_STREAM_SPEED_MS,
  DESIGN_MODE_ASSISTANT_STREAM_START_DELAY_MS,
  DESIGN_MODE_DEMO_RESTART_DELAY_MS,
  DESIGN_MODE_DEMO_RESUME_AFTER_IDLE_MS,
  DESIGN_MODE_DEMO_START_DELAY_MS,
  DESIGN_MODE_EDIT_TOOL_START_DELAY_MS,
  DESIGN_MODE_EDIT_TOOL_SUCCESS_DELAY_MS,
  DESIGN_MODE_HEADLINE_CROSSFADE_MS,
  DESIGN_MODE_CURSOR_RETURN_TRANSITION_MS,
  DESIGN_MODE_CURSOR_SWEEP_TRANSITION_MS,
  DESIGN_MODE_HOVER_STEP_MS,
  DESIGN_MODE_HOVER_SWEEP_STEP_MS,
  DESIGN_MODE_PICKER_ACTIVATE_MS,
  DESIGN_MODE_SELECT_MS,
  DESIGN_MODE_SEND_DELAY_MS,
  DESIGN_MODE_THINKING_START_DELAY_MS,
  DESIGN_MODE_THINKING_STREAM_SPEED_MS,
  DESIGN_MODE_TOOLS_OPEN_MS,
  DESIGN_MODE_TYPE_SPEED_MS,
  buildDesignModeEditRunningTool,
  buildDesignModeEditSucceededTool,
} from "@/lib/design-mode-demo-script";
import type { DesignModeDemoState } from "@/lib/design-mode-demo-state";
import { DESIGN_MODE_BROWSER_URL } from "@/lib/workspace-tool-tabs";
import { CONVERSATION_GUTTER_X, CONVERSATION_MAX_W } from "@/lib/conversation-layout-constants";
import {
  isNestedDesktopPreview,
  useDesktopPreviewDensity,
} from "@/contexts/desktop-preview-density-context";
import { usePrefersReducedMotion } from "@/lib/use-media-query";
import { cn } from "@spiritagent/ui/cn";
import type { ConversationMessageSnapshot, DesktopWorkspaceBinding } from "@/types/spirit-desktop";

type AvailableWorkspace = {
  label: string;
  path: string;
};

export type DemoStaticSnapshot = "defaultEnd";

type DesktopConversationPreviewProps = {
  workspaceRoot: string;
  workspaceBinding?: DesktopWorkspaceBinding;
  availableWorkspaces: AvailableWorkspace[];
  models: ModelPickerModelProfile[];
  catalogHints?: ModelCatalogHint[];
  activeModel: string;
  planMode: boolean;
  demoVariant?: "default" | "agentPlan" | "designMode";
  demoPlaybackActive?: boolean;
  /** Seed a finished default-demo frame; skips playback timers. */
  demoStaticSnapshot?: DemoStaticSnapshot;
  baseToneClassName?: string;
  onSelectWorkspace(workspaceRoot: string): void;
  onSelectNoWorkspace?(): void;
  onAddWorkspace(): void;
  onModelSelect(name: string): void;
  onModelEffortSelect?(ref: ModelRef, effort: ModelEffortSelection): void;
  onPlanModeChange(planMode: boolean): void;
  onPlanReveal?: () => void;
  onPlanContentUpdate?: (content: string) => void;
  onPlanReset?: () => void;
  onWorkspaceToolsOpen?: () => void;
  onWorkspaceToolsClose?: () => void;
  onDesignModeStateChange?: (patch: Partial<DesignModeDemoState>) => void;
  onDesignModeReset?: () => void;
  designModeUserInteractRef?: React.MutableRefObject<(() => void) | null>;
};

function buildDefaultEndSnapshot(
  copy: Messages["desktop"]["conversation"],
): ConversationMessageSnapshot[] {
  const toolCallId = "tool-static-1";
  return [
    {
      id: 1,
      role: "user",
      content: copy.demoUserPrompt,
      pending: false,
    },
    {
      id: 2,
      role: "assistant",
      content: "",
      aux: { thinking: copy.demoThinkingText },
      pending: false,
    },
    {
      id: 3,
      role: "assistant",
      content: "",
      tool: buildSucceededTool(toolCallId, copy),
      pending: false,
    },
    {
      id: 4,
      role: "assistant",
      content: copy.demoAssistantResponse,
      pending: false,
    },
  ];
}

function buildAgentPlanEndSnapshot(
  copy: Messages["desktop"]["conversation"]["agentDemo"],
): ConversationMessageSnapshot[] {
  return [
    {
      id: 1,
      role: "user",
      content: copy.demoUserPrompt,
      pending: false,
    },
    {
      id: 2,
      role: "assistant",
      content: "",
      aux: { thinking: copy.demoThinkingText },
      pending: false,
    },
    {
      id: 3,
      role: "assistant",
      content: "",
      tool: buildAgentImageSucceededTool("tool-static-agent-image", copy),
      pending: false,
    },
    {
      id: 4,
      role: "assistant",
      content: "",
      tool: buildAgentCreatePlanSucceededTool("tool-static-agent-plan", copy),
      pending: false,
    },
    {
      id: 5,
      role: "assistant",
      content: copy.demoAssistantResponse,
      pending: false,
    },
  ];
}

function buildDesignModeEndSnapshot(
  copy: Messages["desktop"]["conversation"]["designDemo"],
): ConversationMessageSnapshot[] {
  return [
    {
      id: 1,
      role: "user",
      content: copy.demoUserPrompt,
      browserElements: [
        {
          id: "design-mode-headline",
          tagName: "h1",
          url: DESIGN_MODE_BROWSER_URL,
          pageUrl: DESIGN_MODE_BROWSER_URL,
        },
      ],
      pending: false,
    },
    {
      id: 2,
      role: "assistant",
      content: "",
      aux: { thinking: copy.demoThinkingText },
      pending: false,
    },
    {
      id: 3,
      role: "assistant",
      content: "",
      tool: buildDesignModeEditSucceededTool("tool-static-design-edit", copy),
      pending: false,
    },
    {
      id: 4,
      role: "assistant",
      content: copy.demoAssistantResponse,
      pending: false,
    },
  ];
}

const DEMO_START_DELAY_MS = 900;
const DEMO_TYPE_SPEED_MS = 30;
const DEMO_SEND_DELAY_MS = 260;
const DEMO_THINKING_START_DELAY_MS = 260;
const DEMO_THINKING_STREAM_SPEED_MS = 10;
const DEMO_TOOL_START_DELAY_MS = 920;
const DEMO_TOOL_SUCCESS_DELAY_MS = 2120;
const DEMO_ASSISTANT_STREAM_START_DELAY_MS = 2380;
const DEMO_ASSISTANT_STREAM_SPEED_MS = 16;
const MANUAL_ASSISTANT_RESPONSE_DELAY_MS = 220;

export function DesktopConversationPreview({
  workspaceRoot,
  workspaceBinding = "project",
  availableWorkspaces,
  models,
  catalogHints,
  activeModel,
  planMode,
  demoVariant = "default",
  demoPlaybackActive = true,
  demoStaticSnapshot,
  baseToneClassName,
  onSelectWorkspace,
  onSelectNoWorkspace,
  onAddWorkspace,
  onModelSelect,
  onModelEffortSelect,
  onPlanModeChange,
  onPlanReveal,
  onPlanContentUpdate,
  onPlanReset,
  onWorkspaceToolsOpen,
  onWorkspaceToolsClose,
  onDesignModeStateChange,
  onDesignModeReset,
  designModeUserInteractRef,
}: DesktopConversationPreviewProps) {
  const { messages: i18nMessages } = useI18n();
  const { t } = useTranslation();
  const prefersReducedMotion = usePrefersReducedMotion();
  const previewDensity = useDesktopPreviewDensity();
  const nestedPreview = isNestedDesktopPreview(previewDensity);
  const conversationCopy = i18nMessages.desktop.conversation;
  const agentDemoCopy = conversationCopy.agentDemo;
  const designDemoCopy = conversationCopy.designDemo;
  const scrollAreaRef = useRef<HTMLDivElement | null>(null);
  const composerRichInputRef = useRef<ComposerRichInputHandle | null>(null);
  const nextMessageIdRef = useRef(1);
  const demoTimersRef = useRef<number[]>([]);
  const manualResponseTimerRef = useRef<number | null>(null);
  const resumeTimeoutRef = useRef<number | null>(null);
  const demoActiveRef = useRef(false);
  const interruptedRef = useRef(false);
  const resumeDemoCycleRef = useRef<(() => void) | null>(null);
  const [composerSegments, setComposerSegments] = useState<RichSegment[]>([]);
  const composer = segmentsToPlainText(composerSegments);
  const setComposer = useCallback(
    (text: string) => setComposerSegments(text ? [{ kind: "text", value: text }] : []),
    [],
  );
  const [browserElementAttachments, setBrowserElementAttachments] = useState<
    BrowserElementAttachment[]
  >([]);
  const activeModelRef = useMemo(
    () =>
      models.find((model) => model.name === activeModel)?.ref ?? {
        providerId: "",
        name: activeModel,
      },
    [models, activeModel],
  );
  const [messages, setMessages] = useState<ConversationMessageSnapshot[]>([]);
  const [hasManualOverride, setHasManualOverride] = useState(false);
  const [busy, setBusy] = useState(false);

  const isStaticDefaultEnd = demoStaticSnapshot === "defaultEnd";
  const isStaticReducedMotion = !isStaticDefaultEnd && demoPlaybackActive && prefersReducedMotion;
  const staticSnapshotMessages = useMemo(() => {
    if (isStaticDefaultEnd) {
      return buildDefaultEndSnapshot(conversationCopy);
    }
    if (isStaticReducedMotion) {
      if (demoVariant === "agentPlan") {
        return buildAgentPlanEndSnapshot(agentDemoCopy);
      }
      if (demoVariant === "designMode") {
        return buildDesignModeEndSnapshot(designDemoCopy);
      }
      return buildDefaultEndSnapshot(conversationCopy);
    }
    return null;
  }, [
    agentDemoCopy,
    conversationCopy,
    demoVariant,
    designDemoCopy,
    isStaticDefaultEnd,
    isStaticReducedMotion,
  ]);

  const modeKey = `${demoStaticSnapshot ?? ""}|${demoPlaybackActive ? "1" : "0"}|${prefersReducedMotion ? "1" : "0"}|${demoVariant}`;
  const [previousModeKey, setPreviousModeKey] = useState(modeKey);
  if (previousModeKey !== modeKey) {
    setPreviousModeKey(modeKey);
    setHasManualOverride(false);
    setMessages([]);
    setComposerSegments([]);
    setBrowserElementAttachments([]);
    setBusy(false);
  }

  const displayedMessages = hasManualOverride
    ? messages
    : (staticSnapshotMessages ?? (demoPlaybackActive ? messages : []));

  const emitPlanReveal = useEffectEvent(() => onPlanReveal?.());
  const emitPlanContentUpdate = useEffectEvent((content: string) => onPlanContentUpdate?.(content));
  const emitPlanReset = useEffectEvent(() => onPlanReset?.());
  const emitWorkspaceToolsOpen = useEffectEvent(() => onWorkspaceToolsOpen?.());
  const emitWorkspaceToolsClose = useEffectEvent(() => onWorkspaceToolsClose?.());
  const emitDesignModeStateChange = useEffectEvent((patch: Partial<DesignModeDemoState>) =>
    onDesignModeStateChange?.(patch),
  );
  const emitDesignModeReset = useEffectEvent(() => onDesignModeReset?.());

  const allocateMessageId = useCallback(() => {
    const nextId = nextMessageIdRef.current;
    nextMessageIdRef.current += 1;
    return nextId;
  }, []);

  const clearDemoTimers = useCallback(() => {
    for (const timeoutId of demoTimersRef.current) {
      window.clearTimeout(timeoutId);
    }
    demoTimersRef.current = [];
  }, []);

  const clearManualResponseTimer = useCallback(() => {
    if (manualResponseTimerRef.current !== null) {
      window.clearTimeout(manualResponseTimerRef.current);
      manualResponseTimerRef.current = null;
    }
  }, []);

  const scheduleDemo = useCallback((callback: () => void, delayMs: number) => {
    const timeoutId = window.setTimeout(callback, delayMs);
    demoTimersRef.current.push(timeoutId);
  }, []);

  const scheduleThinkingStream = useCallback(
    (
      thinkingMessageId: number,
      thinkingText: string,
      thinkingStartAt: number,
      charSpeedMs: number,
    ): number => {
      scheduleDemo(() => {
        if (interruptedRef.current) {
          return;
        }
        setMessages((current) => [
          ...current,
          {
            id: thinkingMessageId,
            role: "assistant",
            content: "",
            aux: { thinking: "" },
            pending: true,
          },
        ]);
      }, thinkingStartAt);

      for (let index = 0; index < thinkingText.length; index += 1) {
        scheduleDemo(
          () => {
            if (interruptedRef.current) {
              return;
            }
            setMessages((current) =>
              current.map((message) =>
                message.id === thinkingMessageId
                  ? { ...message, aux: { thinking: thinkingText.slice(0, index + 1) } }
                  : message,
              ),
            );
          },
          thinkingStartAt + charSpeedMs * (index + 1),
        );
      }

      return thinkingStartAt + charSpeedMs * thinkingText.length + 100;
    },
    [scheduleDemo],
  );

  const pruneInterruptedMessages = (current: ConversationMessageSnapshot[]) =>
    current.filter((message) => !message.pending);

  const clearResumeTimer = useCallback(() => {
    if (resumeTimeoutRef.current !== null) {
      window.clearTimeout(resumeTimeoutRef.current);
      resumeTimeoutRef.current = null;
    }
  }, []);

  const stopDemo = useCallback(() => {
    const wasDemoActive = demoActiveRef.current;
    interruptedRef.current = true;
    clearDemoTimers();
    clearResumeTimer();
    demoActiveRef.current = false;
    if (wasDemoActive) {
      setBusy(false);
    }
  }, [clearDemoTimers, clearResumeTimer]);

  const pauseAndScheduleResume = useCallback(() => {
    if (
      (demoVariant !== "agentPlan" && demoVariant !== "designMode") ||
      !demoPlaybackActive ||
      prefersReducedMotion
    ) {
      return;
    }
    stopDemo();
    clearResumeTimer();
    resumeTimeoutRef.current = window.setTimeout(
      () => {
        resumeTimeoutRef.current = null;
        resumeDemoCycleRef.current?.();
      },
      demoVariant === "designMode"
        ? DESIGN_MODE_DEMO_RESUME_AFTER_IDLE_MS
        : AGENT_PLAN_DEMO_RESUME_AFTER_IDLE_MS,
    );
  }, [clearResumeTimer, demoPlaybackActive, demoVariant, prefersReducedMotion, stopDemo]);

  const takeConversationControl = () => {
    stopDemo();
    setHasManualOverride(true);
    setMessages((current) =>
      pruneInterruptedMessages(hasManualOverride ? current : (staticSnapshotMessages ?? current)),
    );
  };

  const handleComposerChange = (segments: RichSegment[]) => {
    takeConversationControl();
    setComposerSegments(segments);
  };

  const handleSelectWorkspace = (nextWorkspaceRoot: string) => {
    takeConversationControl();
    onSelectWorkspace(nextWorkspaceRoot);
  };

  const handleAddWorkspaceClick = () => {
    takeConversationControl();
    onAddWorkspace();
  };

  const handleModelSelect = (name: string) => {
    takeConversationControl();
    onModelSelect(name);
  };

  const handlePlanModeSelect = (nextPlanMode: boolean) => {
    takeConversationControl();
    onPlanModeChange(nextPlanMode);
  };

  const handleManualSubmit = () => {
    const trimmed = composer.trim();
    if (!trimmed || busy) {
      return;
    }

    takeConversationControl();
    clearManualResponseTimer();
    setBusy(true);

    setMessages((current) => [
      ...current,
      {
        id: allocateMessageId(),
        role: "user",
        content: trimmed,
        pending: false,
      },
    ]);
    setComposer("");

    manualResponseTimerRef.current = window.setTimeout(() => {
      manualResponseTimerRef.current = null;
      setMessages((current) => [
        ...current,
        {
          id: allocateMessageId(),
          role: "assistant",
          content: conversationCopy.manualAssistantResponse,
          pending: false,
        },
      ]);
      setBusy(false);
    }, MANUAL_ASSISTANT_RESPONSE_DELAY_MS);
  };

  useEffect(() => {
    const viewport = scrollAreaRef.current?.querySelector("[data-radix-scroll-area-viewport]");
    if (!(viewport instanceof HTMLDivElement)) {
      return;
    }
    if (displayedMessages.length === 0) {
      viewport.scrollTop = 0;
      return;
    }
    viewport.scrollTop = viewport.scrollHeight;
  }, [displayedMessages]);

  useImperativeHandle<(() => void) | null, (() => void) | null>(
    designModeUserInteractRef,
    () =>
      demoVariant === "designMode"
        ? () => {
            if (interruptedRef.current) {
              return;
            }
            pauseAndScheduleResume();
          }
        : null,
    [demoVariant, pauseAndScheduleResume],
  );

  useEffect(() => {
    let cancelled = false;
    const cleanup = () => {
      cancelled = true;
      interruptedRef.current = true;
      demoActiveRef.current = false;
      clearDemoTimers();
      clearManualResponseTimer();
      clearResumeTimer();
      resumeDemoCycleRef.current = null;
    };

    const resetDemoState = () => {
      nextMessageIdRef.current = 1;
      setHasManualOverride(false);
      setComposer("");
      setBrowserElementAttachments([]);
      setMessages([]);
      setBusy(false);
      if (demoVariant === "agentPlan") {
        emitPlanReset();
        emitWorkspaceToolsClose();
      }
      if (demoVariant === "designMode") {
        emitDesignModeReset();
      }
    };

    if (demoStaticSnapshot === "defaultEnd") {
      interruptedRef.current = true;
      demoActiveRef.current = false;
      clearDemoTimers();
      clearManualResponseTimer();
      clearResumeTimer();
      resumeDemoCycleRef.current = null;
      nextMessageIdRef.current = 5;
      return cleanup;
    }

    if (!demoPlaybackActive) {
      interruptedRef.current = true;
      demoActiveRef.current = false;
      clearDemoTimers();
      clearManualResponseTimer();
      clearResumeTimer();
      resumeDemoCycleRef.current = null;
      nextMessageIdRef.current = 1;
      if (demoVariant === "agentPlan") {
        emitPlanReset();
        emitWorkspaceToolsClose();
      }
      if (demoVariant === "designMode") {
        emitDesignModeReset();
      }
      return cleanup;
    }

    if (prefersReducedMotion) {
      interruptedRef.current = true;
      demoActiveRef.current = false;
      clearDemoTimers();
      clearManualResponseTimer();
      clearResumeTimer();
      resumeDemoCycleRef.current = null;
      nextMessageIdRef.current = (demoVariant === "agentPlan" ? 5 : 4) + 1;
      if (demoVariant === "agentPlan") {
        emitPlanContentUpdate(agentDemoCopy.planMarkdown);
        emitPlanReveal();
        emitWorkspaceToolsOpen();
      } else if (demoVariant === "designMode") {
        emitDesignModeStateChange({
          pickerActive: false,
          hoverTarget: null,
          selectedTarget: null,
          showCursor: false,
          headlineVariant: "improved",
        });
      }
      return cleanup;
    }

    interruptedRef.current = false;

    const beginDefaultDemo = () => {
      if (cancelled || interruptedRef.current) {
        return;
      }

      demoActiveRef.current = true;
      resetDemoState();

      for (let index = 0; index < conversationCopy.demoUserPrompt.length; index += 1) {
        scheduleDemo(
          () => {
            if (interruptedRef.current) {
              return;
            }
            setComposer(conversationCopy.demoUserPrompt.slice(0, index + 1));
          },
          DEMO_TYPE_SPEED_MS * (index + 1),
        );
      }

      const submitAt =
        DEMO_TYPE_SPEED_MS * conversationCopy.demoUserPrompt.length + DEMO_SEND_DELAY_MS;
      const userMessageId = allocateMessageId();
      const thinkingMessageId = allocateMessageId();
      const toolCallId = `tool-${allocateMessageId()}`;
      const assistantMessageId = allocateMessageId();

      scheduleDemo(() => {
        if (interruptedRef.current) {
          return;
        }
        setBusy(true);
        setMessages((current) => [
          ...current,
          {
            id: userMessageId,
            role: "user",
            content: conversationCopy.demoUserPrompt,
            pending: false,
          },
        ]);
        setComposer("");
      }, submitAt);

      const thinkingStartAt = submitAt + DEMO_THINKING_START_DELAY_MS;
      const thinkingCompleteAt = scheduleThinkingStream(
        thinkingMessageId,
        conversationCopy.demoThinkingText,
        thinkingStartAt,
        DEMO_THINKING_STREAM_SPEED_MS,
      );
      const thinkingSettleAt = thinkingCompleteAt + 180;
      const toolStartAt = thinkingSettleAt + 120;
      const toolSuccessAt = toolStartAt + (DEMO_TOOL_SUCCESS_DELAY_MS - DEMO_TOOL_START_DELAY_MS);
      const assistantStartAt =
        toolSuccessAt + (DEMO_ASSISTANT_STREAM_START_DELAY_MS - DEMO_TOOL_SUCCESS_DELAY_MS);

      scheduleDemo(() => {
        if (interruptedRef.current) {
          return;
        }
        setMessages((current) =>
          current.map((message) =>
            message.id === thinkingMessageId ? { ...message, pending: false } : message,
          ),
        );
      }, thinkingSettleAt);

      scheduleDemo(() => {
        if (interruptedRef.current) {
          return;
        }
        setMessages((current) => [
          ...current,
          {
            id: allocateMessageId(),
            role: "assistant",
            content: "",
            tool: buildRunningTool(toolCallId, conversationCopy),
            pending: false,
          },
        ]);
      }, toolStartAt);

      scheduleDemo(() => {
        if (interruptedRef.current) {
          return;
        }
        setMessages((current) =>
          current.map((message) =>
            message.tool?.toolCallId === toolCallId
              ? { ...message, tool: buildSucceededTool(toolCallId, conversationCopy) }
              : message,
          ),
        );
      }, toolSuccessAt);

      scheduleDemo(() => {
        if (interruptedRef.current) {
          return;
        }
        setMessages((current) => [
          ...current,
          {
            id: assistantMessageId,
            role: "assistant",
            content: "",
            pending: true,
          },
        ]);
      }, assistantStartAt);

      for (let index = 0; index < conversationCopy.demoAssistantResponse.length; index += 1) {
        scheduleDemo(
          () => {
            if (interruptedRef.current) {
              return;
            }
            setMessages((current) =>
              current.map((message) =>
                message.id === assistantMessageId
                  ? {
                      ...message,
                      content: conversationCopy.demoAssistantResponse.slice(0, index + 1),
                    }
                  : message,
              ),
            );
          },
          assistantStartAt + DEMO_ASSISTANT_STREAM_SPEED_MS * (index + 1),
        );
      }

      const completeAt =
        assistantStartAt +
        DEMO_ASSISTANT_STREAM_SPEED_MS * conversationCopy.demoAssistantResponse.length +
        240;

      scheduleDemo(() => {
        if (interruptedRef.current) {
          return;
        }
        demoActiveRef.current = false;
        interruptedRef.current = true;
        clearDemoTimers();
        setBusy(false);
        setMessages((current) =>
          current.map((message) =>
            message.id === assistantMessageId ? { ...message, pending: false } : message,
          ),
        );
      }, completeAt);
    };

    const beginAgentPlanDemo = () => {
      if (cancelled || interruptedRef.current) {
        return;
      }

      demoActiveRef.current = true;
      resetDemoState();

      const userPrompt = agentDemoCopy.demoUserPrompt;
      const planMarkdown = agentDemoCopy.planMarkdown;

      for (let index = 0; index < userPrompt.length; index += 1) {
        scheduleDemo(
          () => {
            if (interruptedRef.current) {
              return;
            }
            setComposer(userPrompt.slice(0, index + 1));
          },
          AGENT_PLAN_TYPE_SPEED_MS * (index + 1),
        );
      }

      const submitAt = AGENT_PLAN_TYPE_SPEED_MS * userPrompt.length + AGENT_PLAN_SEND_DELAY_MS;
      const userMessageId = allocateMessageId();
      const thinkingMessageId = allocateMessageId();
      const imageToolCallId = `tool-${allocateMessageId()}`;
      const createPlanToolCallId = `tool-${allocateMessageId()}`;
      const assistantMessageId = allocateMessageId();

      scheduleDemo(() => {
        if (interruptedRef.current) {
          return;
        }
        setBusy(true);
        setMessages((current) => [
          ...current,
          {
            id: userMessageId,
            role: "user",
            content: userPrompt,
            pending: false,
          },
        ]);
        setComposer("");
      }, submitAt);

      const thinkingStartAt = submitAt + AGENT_PLAN_THINKING_START_DELAY_MS;
      const thinkingCompleteAt = scheduleThinkingStream(
        thinkingMessageId,
        agentDemoCopy.demoThinkingText,
        thinkingStartAt,
        AGENT_PLAN_THINKING_STREAM_SPEED_MS,
      );
      const thinkingSettleAt = thinkingCompleteAt + 160;
      const imageToolStartAt = thinkingSettleAt + 120;
      const imageToolSuccessAt =
        imageToolStartAt +
        (AGENT_PLAN_IMAGE_TOOL_SUCCESS_DELAY_MS - AGENT_PLAN_IMAGE_TOOL_START_DELAY_MS);
      const createPlanStartAt =
        imageToolStartAt +
        (AGENT_PLAN_CREATE_PLAN_START_DELAY_MS - AGENT_PLAN_IMAGE_TOOL_START_DELAY_MS);
      const createPlanSuccessAt =
        imageToolStartAt +
        (AGENT_PLAN_CREATE_PLAN_SUCCESS_DELAY_MS - AGENT_PLAN_IMAGE_TOOL_START_DELAY_MS);
      const planRevealAt =
        imageToolStartAt + (AGENT_PLAN_REVEAL_DELAY_MS - AGENT_PLAN_IMAGE_TOOL_START_DELAY_MS);

      scheduleDemo(() => {
        if (interruptedRef.current) {
          return;
        }
        setMessages((current) =>
          current.map((message) =>
            message.id === thinkingMessageId ? { ...message, pending: false } : message,
          ),
        );
      }, thinkingSettleAt);

      scheduleDemo(() => {
        if (interruptedRef.current) {
          return;
        }
        setMessages((current) => [
          ...current,
          {
            id: allocateMessageId(),
            role: "assistant",
            content: "",
            tool: buildAgentImageRunningTool(imageToolCallId, agentDemoCopy),
            pending: false,
          },
        ]);
      }, imageToolStartAt);

      scheduleDemo(() => {
        if (interruptedRef.current) {
          return;
        }
        setMessages((current) =>
          current.map((message) =>
            message.tool?.toolCallId === imageToolCallId
              ? { ...message, tool: buildAgentImageSucceededTool(imageToolCallId, agentDemoCopy) }
              : message,
          ),
        );
      }, imageToolSuccessAt);

      scheduleDemo(() => {
        if (interruptedRef.current) {
          return;
        }
        setMessages((current) => [
          ...current,
          {
            id: allocateMessageId(),
            role: "assistant",
            content: "",
            tool: buildAgentCreatePlanRunningTool(createPlanToolCallId, agentDemoCopy),
            pending: false,
          },
        ]);
      }, createPlanStartAt);

      scheduleDemo(() => {
        if (interruptedRef.current) {
          return;
        }
        setMessages((current) =>
          current.map((message) =>
            message.tool?.toolCallId === createPlanToolCallId
              ? {
                  ...message,
                  tool: buildAgentCreatePlanSucceededTool(createPlanToolCallId, agentDemoCopy),
                }
              : message,
          ),
        );
      }, createPlanSuccessAt);

      scheduleDemo(() => {
        if (cancelled || interruptedRef.current) {
          return;
        }
        emitWorkspaceToolsOpen();
        emitPlanReveal();
      }, planRevealAt);

      for (let index = 0; index < planMarkdown.length; index += 1) {
        scheduleDemo(
          () => {
            if (cancelled || interruptedRef.current) {
              return;
            }
            emitPlanContentUpdate(planMarkdown.slice(0, index + 1));
          },
          planRevealAt + AGENT_PLAN_STREAM_CHAR_MS * (index + 1),
        );
      }

      const planStreamEndAt = planRevealAt + AGENT_PLAN_STREAM_CHAR_MS * planMarkdown.length;
      const assistantStartAt = planStreamEndAt + AGENT_PLAN_ASSISTANT_STREAM_START_DELAY_MS;

      scheduleDemo(() => {
        if (interruptedRef.current) {
          return;
        }
        setMessages((current) => [
          ...current,
          {
            id: assistantMessageId,
            role: "assistant",
            content: "",
            pending: true,
          },
        ]);
      }, assistantStartAt);

      for (let index = 0; index < agentDemoCopy.demoAssistantResponse.length; index += 1) {
        scheduleDemo(
          () => {
            if (interruptedRef.current) {
              return;
            }
            setMessages((current) =>
              current.map((message) =>
                message.id === assistantMessageId
                  ? {
                      ...message,
                      content: agentDemoCopy.demoAssistantResponse.slice(0, index + 1),
                    }
                  : message,
              ),
            );
          },
          assistantStartAt + AGENT_PLAN_ASSISTANT_STREAM_SPEED_MS * (index + 1),
        );
      }

      const completeAt =
        assistantStartAt +
        AGENT_PLAN_ASSISTANT_STREAM_SPEED_MS * agentDemoCopy.demoAssistantResponse.length +
        320;

      scheduleDemo(() => {
        if (interruptedRef.current) {
          return;
        }
        setMessages((current) =>
          current.map((message) =>
            message.id === assistantMessageId ? { ...message, pending: false } : message,
          ),
        );
        setBusy(false);
      }, completeAt);

      scheduleDemo(() => {
        if (interruptedRef.current) {
          return;
        }
        demoActiveRef.current = false;
        interruptedRef.current = false;
        clearDemoTimers();
        beginAgentPlanDemo();
      }, completeAt + AGENT_PLAN_DEMO_RESTART_DELAY_MS);
    };

    const beginDesignModeDemo = () => {
      if (cancelled || interruptedRef.current) {
        return;
      }

      demoActiveRef.current = true;
      resetDemoState();

      const designElementAttachment: BrowserElementAttachment = {
        id: "design-element-headline",
        tagName: "span",
        pageUrl: DESIGN_MODE_BROWSER_URL,
        outerHtml: designDemoCopy.selectedElementHtml,
        screenshotDataUrl: "",
      };

      const userPrompt = designDemoCopy.demoUserPrompt;
      let cursorAt = DESIGN_MODE_TOOLS_OPEN_MS;

      scheduleDemo(() => {
        if (cancelled || interruptedRef.current) {
          return;
        }
        emitWorkspaceToolsOpen();
        emitDesignModeStateChange({ showCursor: true });
      }, cursorAt);

      cursorAt += DESIGN_MODE_PICKER_ACTIVATE_MS;
      scheduleDemo(() => {
        if (cancelled || interruptedRef.current) {
          return;
        }
        emitDesignModeStateChange({
          pickerActive: true,
          hoverTarget: "headline",
          cursorTransitionMs: DESIGN_MODE_CURSOR_RETURN_TRANSITION_MS,
        });
      }, cursorAt);

      cursorAt += DESIGN_MODE_HOVER_SWEEP_STEP_MS;
      scheduleDemo(() => {
        if (cancelled || interruptedRef.current) {
          return;
        }
        emitDesignModeStateChange({
          hoverTarget: "cta",
          cursorTransitionMs: DESIGN_MODE_CURSOR_SWEEP_TRANSITION_MS,
        });
      }, cursorAt);

      cursorAt += DESIGN_MODE_HOVER_STEP_MS;
      scheduleDemo(() => {
        if (cancelled || interruptedRef.current) {
          return;
        }
        emitDesignModeStateChange({
          hoverTarget: "headline",
          cursorTransitionMs: DESIGN_MODE_CURSOR_RETURN_TRANSITION_MS,
        });
      }, cursorAt);

      cursorAt += DESIGN_MODE_SELECT_MS;
      scheduleDemo(() => {
        if (cancelled || interruptedRef.current) {
          return;
        }
        emitDesignModeStateChange({
          hoverTarget: null,
          selectedTarget: "headline",
          showCursor: false,
        });
        setBrowserElementAttachments([designElementAttachment]);
      }, cursorAt);

      for (let index = 0; index < userPrompt.length; index += 1) {
        scheduleDemo(
          () => {
            if (interruptedRef.current) {
              return;
            }
            setComposer(userPrompt.slice(0, index + 1));
          },
          cursorAt + DESIGN_MODE_TYPE_SPEED_MS * (index + 1),
        );
      }

      const submitAt =
        cursorAt + DESIGN_MODE_TYPE_SPEED_MS * userPrompt.length + DESIGN_MODE_SEND_DELAY_MS;
      const userMessageId = allocateMessageId();
      const thinkingMessageId = allocateMessageId();
      const editToolCallId = `tool-${allocateMessageId()}`;
      const assistantMessageId = allocateMessageId();

      scheduleDemo(() => {
        if (cancelled || interruptedRef.current) {
          return;
        }
        setBusy(true);
        emitDesignModeStateChange({ pickerActive: false, selectedTarget: null });
        setMessages((current) => [
          ...current,
          {
            id: userMessageId,
            role: "user",
            content: userPrompt,
            browserElements: [
              {
                id: designElementAttachment.id,
                tagName: designElementAttachment.tagName,
                url: designElementAttachment.pageUrl,
                pageUrl: designElementAttachment.pageUrl,
              },
            ],
            pending: false,
          },
        ]);
        setComposer("");
        setBrowserElementAttachments([]);
      }, submitAt);

      const thinkingStartAt = submitAt + DESIGN_MODE_THINKING_START_DELAY_MS;
      const thinkingCompleteAt = scheduleThinkingStream(
        thinkingMessageId,
        designDemoCopy.demoThinkingText,
        thinkingStartAt,
        DESIGN_MODE_THINKING_STREAM_SPEED_MS,
      );
      const thinkingSettleAt = thinkingCompleteAt + 160;
      const editToolStartAt = thinkingSettleAt + 120;
      const editToolSuccessAt =
        editToolStartAt +
        (DESIGN_MODE_EDIT_TOOL_SUCCESS_DELAY_MS - DESIGN_MODE_EDIT_TOOL_START_DELAY_MS);
      const headlineUpdateAt = editToolSuccessAt + 120;
      const assistantStartAt =
        headlineUpdateAt +
        DESIGN_MODE_HEADLINE_CROSSFADE_MS +
        DESIGN_MODE_ASSISTANT_STREAM_START_DELAY_MS;

      scheduleDemo(() => {
        if (interruptedRef.current) {
          return;
        }
        setMessages((current) =>
          current.map((message) =>
            message.id === thinkingMessageId ? { ...message, pending: false } : message,
          ),
        );
      }, thinkingSettleAt);

      scheduleDemo(() => {
        if (interruptedRef.current) {
          return;
        }
        setMessages((current) => [
          ...current,
          {
            id: allocateMessageId(),
            role: "assistant",
            content: "",
            tool: buildDesignModeEditRunningTool(editToolCallId, designDemoCopy),
            pending: false,
          },
        ]);
      }, editToolStartAt);

      scheduleDemo(() => {
        if (interruptedRef.current) {
          return;
        }
        setMessages((current) =>
          current.map((message) =>
            message.tool?.toolCallId === editToolCallId
              ? {
                  ...message,
                  tool: buildDesignModeEditSucceededTool(editToolCallId, designDemoCopy),
                }
              : message,
          ),
        );
      }, editToolSuccessAt);

      scheduleDemo(() => {
        if (cancelled || interruptedRef.current) {
          return;
        }
        emitDesignModeStateChange({ headlineVariant: "improved" });
      }, headlineUpdateAt);

      scheduleDemo(() => {
        if (interruptedRef.current) {
          return;
        }
        setMessages((current) => [
          ...current,
          {
            id: assistantMessageId,
            role: "assistant",
            content: "",
            pending: true,
          },
        ]);
      }, assistantStartAt);

      for (let index = 0; index < designDemoCopy.demoAssistantResponse.length; index += 1) {
        scheduleDemo(
          () => {
            if (interruptedRef.current) {
              return;
            }
            setMessages((current) =>
              current.map((message) =>
                message.id === assistantMessageId
                  ? {
                      ...message,
                      content: designDemoCopy.demoAssistantResponse.slice(0, index + 1),
                    }
                  : message,
              ),
            );
          },
          assistantStartAt + DESIGN_MODE_ASSISTANT_STREAM_SPEED_MS * (index + 1),
        );
      }

      const completeAt =
        assistantStartAt +
        DESIGN_MODE_ASSISTANT_STREAM_SPEED_MS * designDemoCopy.demoAssistantResponse.length +
        320;

      scheduleDemo(() => {
        if (interruptedRef.current) {
          return;
        }
        setMessages((current) =>
          current.map((message) =>
            message.id === assistantMessageId ? { ...message, pending: false } : message,
          ),
        );
        setBusy(false);
      }, completeAt);

      scheduleDemo(() => {
        if (interruptedRef.current) {
          return;
        }
        demoActiveRef.current = false;
        interruptedRef.current = false;
        clearDemoTimers();
        beginDesignModeDemo();
      }, completeAt + DESIGN_MODE_DEMO_RESTART_DELAY_MS);
    };

    const beginDemo =
      demoVariant === "agentPlan"
        ? beginAgentPlanDemo
        : demoVariant === "designMode"
          ? beginDesignModeDemo
          : beginDefaultDemo;

    const startDemoCycle = () => {
      clearDemoTimers();
      const startDelay =
        demoVariant === "agentPlan"
          ? AGENT_PLAN_DEMO_START_DELAY_MS
          : demoVariant === "designMode"
            ? DESIGN_MODE_DEMO_START_DELAY_MS
            : DEMO_START_DELAY_MS;
      scheduleDemo(beginDemo, startDelay);
    };

    resumeDemoCycleRef.current = () => {
      if (cancelled) {
        return;
      }
      interruptedRef.current = false;
      resetDemoState();
      startDemoCycle();
    };

    startDemoCycle();

    return cleanup;
  }, [
    agentDemoCopy,
    allocateMessageId,
    clearDemoTimers,
    clearManualResponseTimer,
    clearResumeTimer,
    conversationCopy,
    demoPlaybackActive,
    demoStaticSnapshot,
    demoVariant,
    designDemoCopy,
    prefersReducedMotion,
    scheduleDemo,
    scheduleThinkingStream,
    setComposer,
  ]);

  const handleInsertContextTrigger = useCallback(
    (token: "@" | "/") => {
      stopDemo();
      const richInput = composerRichInputRef.current;
      if (richInput) {
        richInput.insertPlainTextAtCaret(token);
      } else {
        setComposerSegments((current) => [...current, { kind: "text", value: token }]);
      }
      queueMicrotask(() => {
        composerRichInputRef.current?.focus();
      });
    },
    [stopDemo],
  );

  const isEmptySession = displayedMessages.length === 0;
  const activeWorkspaceLabel = useMemo(() => {
    if (workspaceBinding === "none") {
      return null;
    }
    const matched = availableWorkspaces.find((workspace) =>
      sameWorkspacePath(workspace.path, workspaceRoot),
    );
    const label = matched?.label.trim() || deriveWorkspaceLabel(workspaceRoot).trim();
    return label || null;
  }, [availableWorkspaces, workspaceBinding, workspaceRoot]);
  const doodleText = activeWorkspaceLabel
    ? t("app.doodle.doSomethingIn", { workspace: activeWorkspaceLabel })
    : t("app.doodle.letsBuild");
  const composerPlaceholder = planMode
    ? t("composer.placeholderWithPlanChip")
    : isEmptySession
      ? t("composer.placeholderEmptySession")
      : t("composer.placeholderContinueSession");

  return (
    <div
      data-spirit-surface="conversation-stage"
      onPointerDownCapture={(event) => {
        if (!event.nativeEvent.isTrusted) {
          return;
        }
        pauseAndScheduleResume();
      }}
      className={cn(
        "relative flex min-h-0 min-w-0 flex-1 flex-col",
        nestedPreview ? "text-xs" : "text-sm",
        baseToneClassName ?? "bg-background",
      )}
    >
      {!isEmptySession ? (
        <ScrollArea
          ref={scrollAreaRef}
          data-spirit-surface="conversation-scroll"
          className={cn("min-h-0 flex-1", baseToneClassName ?? "bg-background")}
          type="hover"
          scrollHideDelay={450}
        >
          <div
            data-spirit-surface="conversation-scroll-body"
            className={cn(
              "min-h-full w-full pb-[calc(11rem+env(safe-area-inset-bottom,0px))]",
              baseToneClassName ?? "bg-background",
            )}
          >
            <div
              data-spirit-surface="conversation-list-shell"
              className={cn(
                "mx-auto w-full overflow-x-hidden pt-6 sm:pt-7",
                CONVERSATION_GUTTER_X,
                CONVERSATION_MAX_W,
              )}
            >
              <div data-spirit-surface="conversation-list" className="space-y-3">
                {displayedMessages.map((message, index) => (
                  <PreviewMessageCard
                    key={conversationMessageDomId(message, index)}
                    listIndex={index}
                    message={message}
                    conversationMessages={displayedMessages}
                    thinkingPolicy={demoVariant === "agentPlan" ? "firstTurnOnly" : "always"}
                    compactAfterPrevious={shouldCompactAfterPreviousMessage(
                      displayedMessages[index - 1],
                      message,
                    )}
                  />
                ))}
              </div>
            </div>
          </div>
        </ScrollArea>
      ) : null}

      <div
        data-spirit-surface="composer-dock"
        className={cn(
          "pointer-events-none absolute inset-x-0 z-10 bg-transparent",
          isEmptySession
            ? cn(
                nestedPreview
                  ? "inset-y-0 flex flex-col items-center justify-center gap-2 pb-3"
                  : "inset-y-0 flex items-center justify-center pb-[env(safe-area-inset-bottom,0px)]",
                CONVERSATION_GUTTER_X,
              )
            : "bottom-0 pt-2 pb-[max(1.25rem,env(safe-area-inset-bottom,0px))]",
        )}
      >
        <div
          className={cn(
            "pointer-events-auto mx-auto w-full",
            nestedPreview ? "max-w-[92%] space-y-1.5" : "space-y-2",
            CONVERSATION_GUTTER_X,
            CONVERSATION_MAX_W,
          )}
        >
          {isEmptySession ? (
            <Doodle className={nestedPreview ? "mb-1 [&_p]:text-lg [&_p]:leading-snug" : undefined}>
              {doodleText}
            </Doodle>
          ) : null}

          {isEmptySession ? (
            <EmptyStateWorkspaceSelector
              currentWorkspaceRoot={workspaceRoot}
              workspaceBinding={workspaceBinding}
              availableWorkspaces={availableWorkspaces}
              disabled={busy}
              onSelectWorkspace={handleSelectWorkspace}
              onSelectNoWorkspace={() => {
                stopDemo();
                onSelectNoWorkspace?.();
              }}
              onAddWorkspace={handleAddWorkspaceClick}
            />
          ) : null}

          <div className="grid gap-1.5">
            <UiPreviewProviders>
              <ComposerSurface
                richInputRef={composerRichInputRef}
                segments={composerSegments}
                localFileAttachments={[]}
                onSegmentsChange={handleComposerChange}
                onSubmit={handleManualSubmit}
                placeholder={composerPlaceholder}
                models={models}
                catalogHints={catalogHints}
                activeModel={activeModelRef}
                agentMode={planMode ? "plan" : "agent"}
                loopEnabled={false}
                canSend={
                  (composer.trim().length > 0 || browserElementAttachments.length > 0) && !busy
                }
                busy={busy}
                showAddContextButton
                canPickLocalFile={false}
                onInsertMentionTrigger={() => handleInsertContextTrigger("@")}
                onInsertCommandTrigger={() => handleInsertContextTrigger("/")}
                onModelSelect={(ref) => handleModelSelect(ref.name)}
                onModelEffortSelect={(ref, effort) => onModelEffortSelect?.(ref, effort)}
                onAgentModeChange={(mode) => handlePlanModeSelect(mode === "plan")}
                browserElementAttachments={browserElementAttachments}
                onElementAttachmentsChange={setBrowserElementAttachments}
              />
            </UiPreviewProviders>
          </div>
        </div>
      </div>
    </div>
  );
}
