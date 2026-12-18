import { LoaderCircle } from "@spiritagent/icons/loader-circle";
import { Search } from "@spiritagent/icons/search";
import {
  DESKTOP_INSET_SURFACE,
  DESKTOP_SETTINGS_CARD_SURFACE,
  DESKTOP_SETTINGS_INSET_DIVIDER,
  DESKTOP_SETTINGS_INSET_DIVIDERS,
} from "@spiritagent/ui/chrome";
import { Sparkles } from "lucide-react";
import { useCallback, useEffect, useEffectEvent, useId, useMemo, useRef, useState } from "react";

import { NoTranslate } from "@/components/no-translate";
import { Button } from "@spiritagent/ui/button";
import { Input } from "@spiritagent/ui/input";
import { Label } from "@spiritagent/ui/label";
import { ScrollArea } from "@spiritagent/ui/scroll-area";
import {
  WindowDialog,
  WindowDialogContent,
  WindowDialogDescription,
  WindowDialogFooter,
  WindowDialogHeader,
  WindowDialogTitle,
} from "@/components/ui/window-dialog";
import { useI18n } from "@/i18n/provider";
import { FONT_WEIGHT_MEDIUM, FONT_WEIGHT_NORMAL } from "@/lib/typography";
import { usePrefersReducedMotion } from "@/lib/use-media-query";
import { cn } from "@spiritagent/ui/cn";

type ProviderRow = {
  id: string;
  label: string;
};

type PreviewProviderCard = {
  id: string;
  displayLabel: string;
  models: string[];
};

type DemoStep =
  | "idle"
  | "picker-open"
  | "provider-selected"
  | "connect-open"
  | "typing"
  | "submitting";

const PROVIDER_PICKER_ROWS: ProviderRow[] = [
  { id: "openai", label: "OpenAI" },
  { id: "anthropic", label: "Anthropic" },
  { id: "google", label: "Google" },
  { id: "vercel-ai-gateway", label: "Vercel AI Gateway" },
  { id: "deepseek", label: "DeepSeek" },
  { id: "openrouter", label: "OpenRouter" },
];

const PREVIEW_PROVIDER_CARDS: PreviewProviderCard[] = [
  {
    id: "openai",
    displayLabel: "OpenAI",
    models: ["GPT-6.3 Astra"],
  },
  {
    id: "deepseek",
    displayLabel: "DeepSeek",
    models: ["DeepSeek V4 Pro"],
  },
];

const DEMO_PROVIDER = PROVIDER_PICKER_ROWS[0]!;
const DEMO_API_KEY_MASK = "************************";
const DEMO_START_DELAY_MS = 1100;
const DEMO_RESTART_DELAY_MS = 2600;
const DEMO_RESUME_AFTER_IDLE_MS = 5000;
const DEMO_PICKER_OPEN_MS = 850;
const DEMO_PROVIDER_SELECT_MS = 900;
const DEMO_CONNECT_OPEN_MS = 820;
const DEMO_TYPE_STEP_MS = 55;
const DEMO_SUBMIT_PAUSE_MS = 650;
const DEMO_CLOSE_PAUSE_MS = 560;

export function DesktopModelsPreview({
  dialogContainer,
  demoPlaybackActive = true,
}: {
  dialogContainer?: HTMLElement | null;
  demoPlaybackActive?: boolean;
}) {
  const { messages } = useI18n();
  const apiKeyInputId = useId();
  const prefersReducedMotion = usePrefersReducedMotion();
  const autoDemoAllowed = demoPlaybackActive && !prefersReducedMotion;
  const rootRef = useRef<HTMLDivElement | null>(null);
  const timeoutsRef = useRef<number[]>([]);
  const resumeTimeoutRef = useRef<number | null>(null);
  const interruptedRef = useRef(false);
  const startDemoCycleRef = useRef<(() => void) | null>(null);
  const [autoDemoOwnsDialog, setAutoDemoOwnsDialog] = useState(false);
  const [demoStep, setDemoStep] = useState<DemoStep>("idle");
  const [demoTypingValue, setDemoTypingValue] = useState("");
  const [disconnectTarget, setDisconnectTarget] = useState<PreviewProviderCard | null>(null);
  const [providerDialogOpen, setProviderDialogOpen] = useState(false);
  const [providerQuery, setProviderQuery] = useState("");
  const [connectDialogOpen, setConnectDialogOpen] = useState(false);
  const [selectedProvider, setSelectedProvider] = useState<ProviderRow | null>(null);
  const [connectApiKey, setConnectApiKey] = useState("");

  const [previousAutoDemoAllowed, setPreviousAutoDemoAllowed] = useState(autoDemoAllowed);
  if (previousAutoDemoAllowed !== autoDemoAllowed) {
    setPreviousAutoDemoAllowed(autoDemoAllowed);
    if (!autoDemoAllowed && autoDemoOwnsDialog) {
      setAutoDemoOwnsDialog(false);
      setSelectedProvider(null);
      setConnectApiKey("");
      setDemoTypingValue("");
      setDemoStep("idle");
      setProviderQuery("");
      setProviderDialogOpen(false);
      setConnectDialogOpen(false);
      setDisconnectTarget(null);
    }
  }

  const filteredProviders = useMemo(() => {
    const query = providerQuery.trim().toLowerCase();
    if (!query) {
      return PROVIDER_PICKER_ROWS;
    }
    return PROVIDER_PICKER_ROWS.filter(
      (row) => row.label.toLowerCase().includes(query) || row.id.toLowerCase().includes(query),
    );
  }, [providerQuery]);

  const openProviderPicker = () => {
    setProviderQuery("");
    setProviderDialogOpen(true);
  };

  const resetConnectWizard = useCallback(() => {
    setSelectedProvider(null);
    setConnectApiKey("");
    setDemoTypingValue("");
    setDemoStep("idle");
  }, []);

  const startConnect = useCallback((provider: ProviderRow) => {
    setSelectedProvider(provider);
    setConnectApiKey("");
    setProviderDialogOpen(false);
    setConnectDialogOpen(true);
  }, []);

  const clearDemoTimers = useCallback(() => {
    for (const timeoutId of timeoutsRef.current) {
      window.clearTimeout(timeoutId);
    }
    timeoutsRef.current = [];
  }, []);

  const clearResumeTimer = useCallback(() => {
    if (resumeTimeoutRef.current !== null) {
      window.clearTimeout(resumeTimeoutRef.current);
      resumeTimeoutRef.current = null;
    }
  }, []);

  const scheduleDemo = useCallback((callback: () => void, delayMs: number) => {
    const timeoutId = window.setTimeout(callback, delayMs);
    timeoutsRef.current.push(timeoutId);
  }, []);

  const stopDemo = useCallback(
    (resetUi: boolean) => {
      interruptedRef.current = true;
      clearDemoTimers();
      clearResumeTimer();
      setDemoStep("idle");
      setDemoTypingValue("");
      if (resetUi) {
        setProviderDialogOpen(false);
        setConnectDialogOpen(false);
        setProviderQuery("");
        setDisconnectTarget(null);
        setSelectedProvider(null);
        setConnectApiKey("");
      }
    },
    [clearDemoTimers, clearResumeTimer],
  );

  const scheduleResumeIfEligible = useCallback(() => {
    clearResumeTimer();
    if (!autoDemoAllowed) {
      return;
    }
    resumeTimeoutRef.current = window.setTimeout(() => {
      resumeTimeoutRef.current = null;
      const interactionRoot = dialogContainer ?? rootRef.current;
      if (interactionRoot && interactionRoot.contains(document.activeElement)) {
        return;
      }
      interruptedRef.current = false;
      setAutoDemoOwnsDialog(false);
      resetConnectWizard();
      setProviderQuery("");
      setProviderDialogOpen(false);
      setConnectDialogOpen(false);
      setDisconnectTarget(null);
      setDemoStep("idle");
      startDemoCycleRef.current?.();
    }, DEMO_RESUME_AFTER_IDLE_MS);
  }, [autoDemoAllowed, clearResumeTimer, dialogContainer, resetConnectWizard]);

  const pauseDemoForUserInteraction = useCallback(() => {
    setAutoDemoOwnsDialog(false);
    stopDemo(false);
    scheduleResumeIfEligible();
  }, [scheduleResumeIfEligible, stopDemo]);

  const handleRootPointerDown = useEffectEvent((event: PointerEvent) => {
    if (!event.isTrusted) {
      return;
    }
    pauseDemoForUserInteraction();
  });

  const handleRootKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (!event.isTrusted) {
      return;
    }
    pauseDemoForUserInteraction();
  });

  const handleRootFocusIn = useEffectEvent(() => {
    pauseDemoForUserInteraction();
  });

  const handleRootFocusOut = useEffectEvent((event: FocusEvent, node: HTMLElement) => {
    const next = event.relatedTarget as Node | null;
    if (next && node.contains(next)) {
      return;
    }
    if (interruptedRef.current && autoDemoAllowed && resumeTimeoutRef.current === null) {
      scheduleResumeIfEligible();
    }
  });

  useEffect(() => {
    const node = dialogContainer ?? rootRef.current;
    if (!node) {
      return;
    }

    const onPointerDown = (event: PointerEvent) => handleRootPointerDown(event);
    const onKeyDown = (event: KeyboardEvent) => handleRootKeyDown(event);
    const onFocusIn = () => handleRootFocusIn();
    const onFocusOut = (event: FocusEvent) => handleRootFocusOut(event, node);

    node.addEventListener("pointerdown", onPointerDown, true);
    node.addEventListener("keydown", onKeyDown, true);
    node.addEventListener("focusin", onFocusIn, true);
    node.addEventListener("focusout", onFocusOut, true);
    return () => {
      node.removeEventListener("pointerdown", onPointerDown, true);
      node.removeEventListener("keydown", onKeyDown, true);
      node.removeEventListener("focusin", onFocusIn, true);
      node.removeEventListener("focusout", onFocusOut, true);
      clearResumeTimer();
    };
  }, [clearResumeTimer, dialogContainer]);

  useEffect(() => {
    if (!autoDemoAllowed) {
      interruptedRef.current = true;
      clearDemoTimers();
      clearResumeTimer();
      startDemoCycleRef.current = null;
      return;
    }

    let cancelled = false;
    interruptedRef.current = false;

    const beginDemoCycle = () => {
      if (cancelled || interruptedRef.current) {
        return;
      }

      setAutoDemoOwnsDialog(true);
      resetConnectWizard();
      setProviderQuery("");
      setProviderDialogOpen(false);
      setConnectDialogOpen(false);
      setDisconnectTarget(null);

      scheduleDemo(() => {
        if (cancelled || interruptedRef.current) {
          return;
        }
        setAutoDemoOwnsDialog(true);
        setDemoStep("picker-open");
        setProviderDialogOpen(true);
      }, DEMO_PICKER_OPEN_MS);

      scheduleDemo(() => {
        if (cancelled || interruptedRef.current) {
          return;
        }
        setDemoStep("provider-selected");
      }, DEMO_PICKER_OPEN_MS + DEMO_PROVIDER_SELECT_MS);

      scheduleDemo(
        () => {
          if (cancelled || interruptedRef.current) {
            return;
          }
          setAutoDemoOwnsDialog(true);
          startConnect(DEMO_PROVIDER);
          setDemoStep("connect-open");
        },
        DEMO_PICKER_OPEN_MS + DEMO_PROVIDER_SELECT_MS + 180,
      );

      scheduleDemo(
        () => {
          if (cancelled || interruptedRef.current) {
            return;
          }
          setDemoStep("typing");
          setDemoTypingValue("");
          setConnectApiKey("");
        },
        DEMO_PICKER_OPEN_MS + DEMO_PROVIDER_SELECT_MS + DEMO_CONNECT_OPEN_MS,
      );

      for (let index = 0; index < DEMO_API_KEY_MASK.length; index += 1) {
        scheduleDemo(
          () => {
            if (cancelled || interruptedRef.current) {
              return;
            }
            const nextValue = DEMO_API_KEY_MASK.slice(0, index + 1);
            setDemoTypingValue(nextValue);
            setConnectApiKey(nextValue);
          },
          DEMO_PICKER_OPEN_MS +
            DEMO_PROVIDER_SELECT_MS +
            DEMO_CONNECT_OPEN_MS +
            DEMO_TYPE_STEP_MS * (index + 1),
        );
      }

      const submitAt =
        DEMO_PICKER_OPEN_MS +
        DEMO_PROVIDER_SELECT_MS +
        DEMO_CONNECT_OPEN_MS +
        DEMO_TYPE_STEP_MS * DEMO_API_KEY_MASK.length +
        DEMO_SUBMIT_PAUSE_MS;

      scheduleDemo(() => {
        if (cancelled || interruptedRef.current) {
          return;
        }
        setDemoStep("submitting");
      }, submitAt);

      scheduleDemo(() => {
        if (cancelled || interruptedRef.current) {
          return;
        }
        setAutoDemoOwnsDialog(false);
        setConnectDialogOpen(false);
      }, submitAt + DEMO_CLOSE_PAUSE_MS);

      scheduleDemo(
        () => {
          if (cancelled || interruptedRef.current) {
            return;
          }
          resetConnectWizard();
          clearDemoTimers();
          beginDemoCycle();
        },
        submitAt + DEMO_CLOSE_PAUSE_MS + DEMO_RESTART_DELAY_MS,
      );
    };

    startDemoCycleRef.current = () => {
      clearDemoTimers();
      scheduleDemo(beginDemoCycle, DEMO_START_DELAY_MS);
    };

    startDemoCycleRef.current();

    return () => {
      cancelled = true;
      interruptedRef.current = true;
      clearDemoTimers();
      clearResumeTimer();
      startDemoCycleRef.current = null;
    };
  }, [
    autoDemoAllowed,
    clearDemoTimers,
    clearResumeTimer,
    resetConnectWizard,
    scheduleDemo,
    startConnect,
  ]);

  const displayedConnectApiKey =
    demoStep === "typing" || demoStep === "submitting" ? demoTypingValue : connectApiKey;
  const demoConnectButtonBusy = demoStep === "submitting";
  const isDemoProviderHighlighted =
    demoStep === "provider-selected" ||
    demoStep === "connect-open" ||
    demoStep === "typing" ||
    demoStep === "submitting";

  return (
    <div ref={rootRef} className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className={`text-xl ${FONT_WEIGHT_MEDIUM} tracking-tight text-foreground`}>
          {messages.desktop.models.heading}
        </p>
        <Button type="button" size="sm" onClick={openProviderPicker}>
          {messages.desktop.models.connectProvider}
        </Button>
      </div>

      <div className="space-y-3">
        {PREVIEW_PROVIDER_CARDS.map((card) => (
          <div key={card.id} className={cn(DESKTOP_SETTINGS_CARD_SURFACE, "overflow-hidden")}>
            <div
              className={cn(
                DESKTOP_SETTINGS_INSET_DIVIDER,
                "flex items-center justify-between gap-3 px-4 py-3 sm:px-5",
              )}
            >
              <div className="flex min-w-0 items-center gap-2">
                <Sparkles
                  aria-hidden
                  className="size-4 shrink-0 text-muted-foreground"
                  strokeWidth={1.75}
                />
                <span className={`text-sm ${FONT_WEIGHT_NORMAL} text-foreground`}>
                  <NoTranslate>{card.displayLabel}</NoTranslate>
                </span>
              </div>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="shrink-0"
                onClick={() => setDisconnectTarget(card)}
              >
                {messages.desktop.models.disconnectProvider}
              </Button>
            </div>

            <div className={DESKTOP_SETTINGS_INSET_DIVIDERS}>
              {card.models.map((modelName) => (
                <div
                  key={modelName}
                  className="flex w-full flex-col gap-2 px-4 py-3 text-start sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:px-5"
                >
                  <div className="min-w-0 flex-1">
                    <span className={`text-sm ${FONT_WEIGHT_NORMAL} text-foreground`}>
                      <NoTranslate>{modelName}</NoTranslate>
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>

      <WindowDialog
        open={disconnectTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            setDisconnectTarget(null);
          }
        }}
      >
        <WindowDialogContent className="sm:max-w-md" container={dialogContainer}>
          <WindowDialogHeader>
            <WindowDialogTitle>
              {messages.desktop.models.disconnectDialogTitle(disconnectTarget?.displayLabel ?? "")}
            </WindowDialogTitle>
            <WindowDialogDescription>
              {messages.desktop.models.disconnectDialogDescription}
            </WindowDialogDescription>
          </WindowDialogHeader>
          <WindowDialogFooter>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                pauseDemoForUserInteraction();
                setDisconnectTarget(null);
              }}
            >
              {messages.desktop.models.cancel}
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              onClick={() => {
                pauseDemoForUserInteraction();
                setDisconnectTarget(null);
              }}
            >
              {messages.desktop.models.disconnectProvider}
            </Button>
          </WindowDialogFooter>
        </WindowDialogContent>
      </WindowDialog>

      <WindowDialog
        open={providerDialogOpen}
        onOpenChange={(open) => {
          setProviderDialogOpen(open);
          if (!open) {
            setProviderQuery("");
          }
        }}
      >
        <WindowDialogContent
          className="sm:max-w-xl"
          container={dialogContainer}
          hasDescription={false}
        >
          <WindowDialogHeader>
            <WindowDialogTitle aria-label={messages.desktop.models.providerDialogTitle}>
              {messages.desktop.models.connectProvider}
            </WindowDialogTitle>
          </WindowDialogHeader>
          <div className="grid gap-3 py-1">
            <div className="relative">
              <Search
                className="pointer-events-none absolute start-3 top-1/2 z-10 size-3.5 -translate-y-1/2 text-muted-foreground"
                aria-hidden
                strokeWidth={1.75}
              />
              <Input
                value={providerQuery}
                onChange={(event) => {
                  pauseDemoForUserInteraction();
                  setProviderQuery(event.target.value);
                }}
                aria-label={messages.desktop.models.searchPlaceholder}
                placeholder={messages.desktop.models.searchPlaceholder}
                autoComplete="off"
                className="ps-9 pe-3.5"
              />
            </div>
            <ScrollArea className="h-[min(28rem,calc(100dvh-6rem))] rounded-md border border-border/40">
              <div className="px-1 py-[3px]">
                {filteredProviders.length === 0 ? (
                  <p className="px-2 py-6 text-center text-sm text-muted-foreground">
                    {messages.desktop.models.noMatches}
                  </p>
                ) : (
                  filteredProviders.map((row) => (
                    <button
                      key={row.id}
                      type="button"
                      className={cn(
                        DESKTOP_INSET_SURFACE,
                        "flex w-full items-center gap-2.5 rounded-md px-3 py-[11px] text-start text-sm transition-colors hover:before:bg-muted/60 focus-visible:outline-none focus-visible:before:ring-2 focus-visible:before:ring-inset focus-visible:before:ring-ring/50",
                        row.id === DEMO_PROVIDER.id &&
                          isDemoProviderHighlighted &&
                          "before:bg-muted/60 text-foreground",
                      )}
                      onClick={() => {
                        pauseDemoForUserInteraction();
                        startConnect(row);
                      }}
                    >
                      <Sparkles
                        aria-hidden
                        className="size-4 shrink-0 text-muted-foreground"
                        strokeWidth={1.75}
                      />
                      <span className="min-w-0 flex-1 truncate">
                        <NoTranslate>{row.label}</NoTranslate>
                      </span>
                    </button>
                  ))
                )}
              </div>
            </ScrollArea>
          </div>
        </WindowDialogContent>
      </WindowDialog>

      <WindowDialog
        open={connectDialogOpen}
        onOpenChange={(open) => {
          setConnectDialogOpen(open);
          if (!open) {
            resetConnectWizard();
          }
        }}
      >
        <WindowDialogContent
          className="sm:max-w-lg"
          container={dialogContainer}
          hasDescription={false}
        >
          <WindowDialogHeader>
            <WindowDialogTitle>
              {selectedProvider !== null ? (
                <NoTranslate>
                  {messages.desktop.models.connectNamedProviderTitle(selectedProvider.label)}
                </NoTranslate>
              ) : (
                messages.desktop.models.connectProvider
              )}
            </WindowDialogTitle>
          </WindowDialogHeader>

          <div className="grid gap-1.5 py-1">
            <div className="flex items-center gap-0.5">
              <Label htmlFor={apiKeyInputId}>{messages.desktop.models.apiKeyLabel}</Label>
              <span aria-hidden="true" className="text-xs text-muted-foreground">
                *
              </span>
            </div>
            <Input
              id={apiKeyInputId}
              dir="ltr"
              type={demoStep === "typing" || demoStep === "submitting" ? "text" : "password"}
              value={displayedConnectApiKey}
              disabled={demoConnectButtonBusy}
              onChange={(event) => {
                pauseDemoForUserInteraction();
                setConnectApiKey(event.target.value);
              }}
              placeholder={messages.desktop.models.apiKeyPlaceholder}
              autoComplete="off"
            />
          </div>

          <WindowDialogFooter>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={demoConnectButtonBusy}
              onClick={() => {
                pauseDemoForUserInteraction();
                setConnectDialogOpen(false);
              }}
            >
              {messages.desktop.models.cancel}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={demoConnectButtonBusy || !displayedConnectApiKey.trim()}
              onClick={() => {
                pauseDemoForUserInteraction();
                setConnectDialogOpen(false);
              }}
            >
              {demoConnectButtonBusy ? (
                <LoaderCircle aria-hidden className="size-4 animate-spin" strokeWidth={1.75} />
              ) : null}
              {messages.desktop.models.connectProvider}
            </Button>
          </WindowDialogFooter>
        </WindowDialogContent>
      </WindowDialog>
    </div>
  );
}
