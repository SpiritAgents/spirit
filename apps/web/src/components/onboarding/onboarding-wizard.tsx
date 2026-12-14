import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";

import { SpiritGlassLogo, spiritGlassLogoMaskStyle } from "@spiritagent/brand";

import { OnboardingAppearanceControls } from "@/components/onboarding/onboarding-appearance-step";
import { OnboardingAttributionControls } from "@/components/onboarding/onboarding-attribution-step";
import { OnboardingConnectControls } from "@/components/onboarding/onboarding-connect-step";
import type { SettingsFormState } from "@/components/settings/types";
import { Button } from "@spiritagent/ui/button";
import { DESKTOP_PAGE_TITLE_CLASS } from "@/lib/desktop-typography";
import { desktopFullscreenOverlayTintClass } from "@/lib/desktop-translucency-surface";
import { isMacDesktopPlatform, type ShellOverlayPhase } from "@/lib/desktop-shell";
import {
  createOnboardingTrackpadSwipeTracker,
  shouldTriggerOnboardingEnterAdvance,
} from "@/lib/onboarding";
import { prefersReducedMotion } from "@/lib/reduce-motion";
import { useAppearance } from "@/hooks/useAppearance";
import { cn } from "@spiritagent/ui/cn";
import type {
  ProviderAuthBeginRequest,
  ProviderAuthBeginResponse,
  ProviderAuthCancelRequest,
  ProviderAuthPollRequest,
  ProviderAuthPollResponse,
  ProviderConnectRequest,
  ProviderConnectResponse,
  ProviderContributionSummaryDto,
  ProviderManualModelsAddRequest,
  ProviderManualModelsAddResponse,
  ProviderModelsRefreshRequest,
  ProviderModelsRefreshResponse,
} from "@spiritagent/api/types";

const ONBOARDING_LOGO_WIDTH_PX = 72;

/** Matches the duration of `spirit-oobe-step-exit-*` in styles.css */
const STEP_EXIT_MS = 200;
/** Duration of the full-layer fade-out after clicking Done */
const WIZARD_EXIT_MS = 360;
/** How long after entering the welcome step the product name fades in (counted from entering Step 1, independent of the snapshot) */
const WELCOME_TITLE_DELAY_MS = 500;
/** How long after entering the welcome step Continue fades in (counted from entering Step 1, independent of the snapshot) */
const WELCOME_CONTINUE_DELAY_MS = 1000;
/** Matches the single-sweep duration of `.spirit-launch-shimmer-sweep` in styles.css */
const LAUNCH_SHIMMER_CYCLE_MS = 2900;
/** Ends the shimmer before the CSS iteration jumps back to 125%, avoiding the visual of "a new round just starting then being cut off" */
const SHIMMER_FINISH_BEFORE_ITERATION_MS = 120;

/** Reads the remaining time until the current shimmer sweep round ends (Web Animations API, slightly ahead of the iteration boundary). */
function readShimmerRemainingMs(el: HTMLElement): number {
  const anim = typeof el.getAnimations === "function" ? el.getAnimations()[0] : undefined;
  if (anim != null && anim.currentTime != null) {
    const timing = anim.effect?.getComputedTiming();
    const duration =
      typeof timing?.duration === "number" && timing.duration > 0
        ? timing.duration
        : LAUNCH_SHIMMER_CYCLE_MS;
    const phase = Number(anim.currentTime) % duration;
    const untilIteration = phase === 0 ? duration : duration - phase;
    return Math.max(0, untilIteration - SHIMMER_FINISH_BEFORE_ITERATION_MS);
  }
  return LAUNCH_SHIMMER_CYCLE_MS - SHIMMER_FINISH_BEFORE_ITERATION_MS;
}

type WizardPhase = "running" | "leaving" | "gone";
type OnboardingStep = 1 | 2 | 3 | 4;
type StepDirection = "forward" | "backward";

type LeavingStepState = {
  step: OnboardingStep;
  direction: StepDirection;
  /** Freezes the list bottom-edge fade during the Step 3 exit animation, so the mask does not flash away after remount. */
  connectBottomFade?: boolean;
};

type OnboardingWizardProps = {
  /** When true the wizard is shown; when it becomes false, it plays the fade-out and then unmounts. */
  active: boolean;
  /** translucency (Win Mica / macOS Vibrancy): consistent with launch-splash; when enabled, uses the fullscreen overlay tint. */
  useTranslucency?: boolean;
  settings: SettingsFormState;
  onSavePatch: (patch: Partial<SettingsFormState>) => Promise<boolean | void>;
  /** Provider catalog contributions from Daemon `provider.listCatalog`. */
  providerCatalog: readonly ProviderContributionSummaryDto[];
  modelsBusy: boolean;
  onProviderConnect: (request: ProviderConnectRequest) => Promise<ProviderConnectResponse>;
  onProviderModelsRefresh: (
    request: ProviderModelsRefreshRequest,
    options?: { reportError?: boolean },
  ) => Promise<ProviderModelsRefreshResponse>;
  onProviderManualModelsAdd: (
    request: ProviderManualModelsAddRequest,
  ) => Promise<ProviderManualModelsAddResponse>;
  onProviderAuthBegin: (request: ProviderAuthBeginRequest) => Promise<ProviderAuthBeginResponse>;
  onProviderAuthPoll: (request: ProviderAuthPollRequest) => Promise<ProviderAuthPollResponse>;
  onProviderAuthCancel: (request: ProviderAuthCancelRequest) => Promise<{ ok: true }>;
  onOpenExternalUrl?: (url: string) => Promise<void>;
  /** Clicking Done: the host persists onboardingCompleted and closes the wizard. */
  onDone: () => Promise<boolean | void> | void;
  /** Phase changes during the mount lifetime (so the host does not reveal app-body early, before leaving). */
  onPhaseChange?: (phase: ShellOverlayPhase) => void;
};

/** Content-block marker for entry stagger: the larger the index, the later it appears (40ms increments). */
function oobeBlockProps(index: number): {
  "data-oobe-block": true;
  style: CSSProperties;
} {
  return {
    "data-oobe-block": true,
    style: { "--spirit-oobe-block": index } as CSSProperties,
  };
}

/**
 * First-run (OOBE) wizard: a full-window overlay layered below LaunchSplash (z-200) and Radix
 * overlays (z-50), above the main UI. Three-step flow: welcome / appearance / connect providers.
 */
export function OnboardingWizard({
  active,
  useTranslucency = false,
  settings,
  onSavePatch,
  providerCatalog,
  modelsBusy,
  onProviderConnect,
  onProviderModelsRefresh,
  onProviderManualModelsAdd,
  onProviderAuthBegin,
  onProviderAuthPoll,
  onProviderAuthCancel,
  onOpenExternalUrl,
  onDone,
  onPhaseChange,
}: OnboardingWizardProps) {
  const { t } = useTranslation();
  const headingId = useId();
  const activeStepContainerRef = useRef<HTMLDivElement>(null);
  const [phase, setPhase] = useState<WizardPhase>(() => (active ? "running" : "gone"));
  const [step, setStep] = useState<OnboardingStep>(1);
  const [doneBusy, setDoneBusy] = useState(false);
  const [doneError, setDoneError] = useState<string | null>(null);
  const doneBusyRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  /**
   * Most recent navigation direction. Must be independent state rather than derived from
   * leavingStep: a derived value would fall back once the exiting node is cleared, renaming the
   * entering node's class and restarting the CSS animation from the beginning.
   */
  const [direction, setDirection] = useState<StepDirection>("forward");
  /** The first entry into Step 1 plays no entry animation; enabled only after the user manually continues/goes back. */
  const [hasManualNavigation, setHasManualNavigation] = useState(false);
  /** The old step currently exiting; cleared after its animation finishes. */
  const [leavingStep, setLeavingStep] = useState<LeavingStepState | null>(null);
  /** Snapshot of the Step 3 list bottom-edge fade, used to freeze the mask on exit remount. */
  const connectBottomFadeRef = useRef(false);
  const handleConnectBottomFadeChange = useCallback((hasMoreBelow: boolean) => {
    connectBottomFadeRef.current = hasMoreBelow;
  }, []);
  if (active) {
    if (phase !== "running") {
      setPhase("running");
    }
  } else if (phase === "running") {
    setPhase((current) => (current === "gone" ? current : "leaving"));
  }

  useEffect(() => {
    if (phase !== "leaving") {
      return;
    }
    const id = window.setTimeout(() => {
      setPhase("gone");
    }, WIZARD_EXIT_MS);
    return () => window.clearTimeout(id);
  }, [phase]);

  useEffect(() => {
    if (leavingStep === null) {
      return;
    }
    const id = window.setTimeout(() => {
      setLeavingStep(null);
    }, STEP_EXIT_MS);
    return () => window.clearTimeout(id);
  }, [leavingStep]);

  useLayoutEffect(() => {
    onPhaseChange?.(phase);
  }, [onPhaseChange, phase]);

  const goToStep = useCallback(
    (next: OnboardingStep) => {
      if (next === step || doneBusyRef.current) {
        return;
      }
      const nextDirection: StepDirection = next > step ? "forward" : "backward";
      setDoneError(null);
      setHasManualNavigation(true);
      setDirection(nextDirection);
      setLeavingStep({
        step,
        direction: nextDirection,
        ...(step === 3 ? { connectBottomFade: connectBottomFadeRef.current } : {}),
      });
      setStep(next);
    },
    [step],
  );

  const handleDone = useCallback(async () => {
    if (doneBusyRef.current) {
      return;
    }
    doneBusyRef.current = true;
    setDoneBusy(true);
    setDoneError(null);
    try {
      const result = await onDone();
      if (mountedRef.current && result === false) {
        setDoneError(t("onboarding.saveFailed"));
      }
    } catch (error) {
      if (mountedRef.current) {
        setDoneError(
          error instanceof Error && error.message.trim()
            ? error.message
            : t("onboarding.saveFailed"),
        );
      }
    } finally {
      doneBusyRef.current = false;
      if (mountedRef.current) {
        setDoneBusy(false);
      }
    }
  }, [onDone, t]);

  useEffect(() => {
    if (!active || phase !== "running") {
      return;
    }
    const heading = activeStepContainerRef.current?.querySelector<HTMLElement>(
      `[data-oobe-step="${step}"] h1`,
    );
    heading?.focus({ preventScroll: true });
  }, [active, phase, step]);

  const swipeTrackerRef = useRef<ReturnType<typeof createOnboardingTrackpadSwipeTracker> | null>(
    null,
  );

  useEffect(() => {
    if (!active || phase !== "running") {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!shouldTriggerOnboardingEnterAdvance(event)) {
        return;
      }
      event.preventDefault();
      if (step < 4) {
        goToStep((step + 1) as OnboardingStep);
      } else {
        void handleDone();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [active, goToStep, handleDone, phase, step]);

  useEffect(() => {
    if (!active || phase !== "running" || !isMacDesktopPlatform()) {
      swipeTrackerRef.current?.reset();
      return;
    }
    return () => {
      swipeTrackerRef.current?.reset();
    };
  }, [active, phase]);

  useEffect(() => {
    if (!active || phase !== "running" || !isMacDesktopPlatform()) {
      return;
    }
    if (!swipeTrackerRef.current) {
      swipeTrackerRef.current = createOnboardingTrackpadSwipeTracker();
    }
    const tracker = swipeTrackerRef.current;
    const handleWheel = (event: WheelEvent) => {
      const swipeDirection = tracker.handleWheel(event);
      if (!swipeDirection) {
        return;
      }
      if (swipeDirection === "forward" && step < 4) {
        goToStep((step + 1) as OnboardingStep);
      } else if (swipeDirection === "backward" && step > 1) {
        goToStep((step - 1) as OnboardingStep);
      }
    };
    window.addEventListener("wheel", handleWheel, { passive: true });
    return () => {
      window.removeEventListener("wheel", handleWheel);
    };
  }, [active, goToStep, phase, step]);

  if (phase === "gone") {
    return null;
  }

  const exiting = phase === "leaving";

  const renderStep = (
    target: OnboardingStep,
    options?: Pick<LeavingStepState, "connectBottomFade"> & { leaving?: boolean },
  ): ReactNode => {
    const activeHeadingId = options?.leaving ? undefined : headingId;
    switch (target) {
      case 1:
        return <OnboardingWelcomeStep headingId={activeHeadingId} onContinue={() => goToStep(2)} />;
      case 2:
        return (
          <OnboardingAppearanceStep
            headingId={activeHeadingId}
            settings={settings}
            onSavePatch={onSavePatch}
            onBack={() => goToStep(1)}
            onContinue={() => goToStep(3)}
          />
        );
      case 3:
        return (
          <OnboardingConnectStep
            headingId={activeHeadingId}
            modelsBusy={modelsBusy}
            providerCatalog={providerCatalog}
            onProviderConnect={onProviderConnect}
            onProviderModelsRefresh={onProviderModelsRefresh}
            onProviderManualModelsAdd={onProviderManualModelsAdd}
            onProviderAuthBegin={onProviderAuthBegin}
            onProviderAuthPoll={onProviderAuthPoll}
            onProviderAuthCancel={onProviderAuthCancel}
            onOpenExternalUrl={onOpenExternalUrl}
            onBack={() => goToStep(2)}
            onContinue={() => goToStep(4)}
            onBottomFadeChange={options?.leaving ? undefined : handleConnectBottomFadeChange}
            pinnedBottomFade={options?.leaving ? options.connectBottomFade : undefined}
            freezeBottomFade={options?.leaving === true}
          />
        );
      case 4:
        return (
          <OnboardingAttributionStep
            headingId={activeHeadingId}
            settings={settings}
            onSavePatch={onSavePatch}
            onBack={() => goToStep(3)}
            onDone={() => void handleDone()}
            doneBusy={doneBusy}
            doneError={doneError}
          />
        );
    }
  };

  return (
    <div
      data-spirit-surface="onboarding-wizard"
      role="dialog"
      aria-modal="true"
      aria-labelledby={headingId}
      aria-hidden={exiting}
      className={cn(
        // z-40: below Radix overlays (Dialog/Select etc. at z-50) so dialogs inside the wizard can
        // stay on top; still above the main UI so it covers the already-revealed app-body during
        // the fade-out.
        "fixed inset-0 z-40 flex flex-col overscroll-x-none",
        desktopFullscreenOverlayTintClass(useTranslucency),
        "transition-opacity duration-[360ms] ease-out motion-reduce:duration-150",
        exiting ? "pointer-events-none opacity-0" : "opacity-100",
      )}
    >
      <div ref={activeStepContainerRef} className="relative min-h-0 flex-1">
        {leavingStep !== null ? (
          <div
            key={`oobe-leaving-${leavingStep.step}`}
            aria-hidden
            inert
            className={cn(
              "pointer-events-none absolute inset-0",
              leavingStep.direction === "forward"
                ? "spirit-oobe-step-exit-forward"
                : "spirit-oobe-step-exit-backward",
            )}
          >
            {renderStep(leavingStep.step, {
              leaving: true,
              connectBottomFade: leavingStep.connectBottomFade,
            })}
          </div>
        ) : null}
        <div
          key={`oobe-step-${step}`}
          data-oobe-step={step}
          className={cn(
            "absolute inset-0",
            hasManualNavigation &&
              (direction === "forward"
                ? "spirit-oobe-step-enter-forward"
                : "spirit-oobe-step-enter-backward"),
          )}
        >
          {renderStep(step)}
        </div>
      </div>
    </div>
  );
}

/** Shared layout + bottom navigation row for Step 2/3. */
function OnboardingStepShell({
  headingId,
  title,
  children,
  footer,
  error,
  contentLayout = "spread",
}: {
  headingId?: string;
  title: string;
  children: ReactNode;
  footer: ReactNode;
  error?: string | null;
  /**
   * spread: title top-aligned, content area flex-1 (Step 3's long list).
   * centered: title and content vertically centered as a group, title directly above the content (Step 2).
   */
  contentLayout?: "spread" | "centered";
}) {
  if (contentLayout === "centered") {
    return (
      <div className="flex h-full min-h-0 flex-col items-center px-8 pb-8">
        <div className="flex min-h-0 w-full flex-1 flex-col items-center justify-center">
          <h1
            id={headingId}
            tabIndex={-1}
            {...oobeBlockProps(0)}
            className={cn("shrink-0 outline-none", DESKTOP_PAGE_TITLE_CLASS)}
          >
            {title}
          </h1>
          <div {...oobeBlockProps(1)} className="flex w-full flex-col items-center pt-8">
            {children}
          </div>
        </div>
        {error ? (
          <p role="alert" className="pt-3 text-center text-xs text-destructive">
            {error}
          </p>
        ) : null}
        <div {...oobeBlockProps(2)} className="flex shrink-0 items-center gap-3 pt-6">
          {footer}
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col items-center px-8 pt-14 pb-8">
      <h1
        id={headingId}
        tabIndex={-1}
        {...oobeBlockProps(0)}
        className={cn("shrink-0 outline-none", DESKTOP_PAGE_TITLE_CLASS)}
      >
        {title}
      </h1>
      <div {...oobeBlockProps(1)} className="flex min-h-0 w-full flex-1 flex-col items-center pt-8">
        {children}
      </div>
      {error ? (
        <p role="alert" className="pt-3 text-center text-xs text-destructive">
          {error}
        </p>
      ) : null}
      <div {...oobeBlockProps(2)} className="flex shrink-0 items-center gap-3 pt-6">
        {footer}
      </div>
    </div>
  );
}

/** Step 1: centered brand icon and product name; the title and Continue fade in at a fixed timing of 0.5s / 1s after entry; the shimmer finishes its current round independently. */
function OnboardingWelcomeStep({
  headingId,
  onContinue,
}: {
  headingId?: string;
  onContinue: () => void;
}) {
  const { t } = useTranslation();
  const [titleVisible, setTitleVisible] = useState(false);
  const [continueVisible, setContinueVisible] = useState(false);
  const [shimmerActive, setShimmerActive] = useState(() => !prefersReducedMotion());
  const shimmerSweepRef = useRef<HTMLDivElement>(null);

  // The shimmer is decoupled from Continue: on mount it schedules a natural end based on the
  // current sweep phase, without blocking the button
  useLayoutEffect(() => {
    const el = shimmerSweepRef.current;
    if (!el) {
      return;
    }
    if (prefersReducedMotion()) {
      return;
    }
    const remainingMs = readShimmerRemainingMs(el);
    const id = window.setTimeout(() => {
      setShimmerActive(false);
    }, remainingMs);
    return () => window.clearTimeout(id);
  }, []);

  // Fixed timing counted from entering Step 1, independent of snapshot readiness (first entry and
  // returning from Step 2 feel the same)
  useEffect(() => {
    const titleTimeout = window.setTimeout(() => setTitleVisible(true), WELCOME_TITLE_DELAY_MS);

    const continueId = window.setTimeout(() => {
      setContinueVisible(true);
    }, WELCOME_CONTINUE_DELAY_MS);

    return () => {
      window.clearTimeout(titleTimeout);
      window.clearTimeout(continueId);
    };
  }, []);

  return (
    <div {...oobeBlockProps(0)} className="flex h-full flex-col items-center justify-center">
      <div className="relative shrink-0" style={{ width: ONBOARDING_LOGO_WIDTH_PX }}>
        <SpiritGlassLogo width={ONBOARDING_LOGO_WIDTH_PX} className="relative z-0" />
        {/* Keep the DOM stably mounted, avoiding re-render remounts that would restart the sweep from 125% */}
        <div
          className={cn(
            "pointer-events-none absolute inset-0 z-10 overflow-hidden",
            !shimmerActive && "invisible",
          )}
          style={spiritGlassLogoMaskStyle()}
          aria-hidden={!shimmerActive}
        >
          <div
            ref={shimmerSweepRef}
            className={cn(
              "spirit-launch-shimmer-sweep",
              !shimmerActive && "animate-none opacity-0",
            )}
          />
        </div>
      </div>
      <h1
        id={headingId}
        tabIndex={-1}
        className={cn(
          "mt-5 text-3xl font-normal tracking-tight text-foreground outline-none",
          "transition-opacity duration-200 ease-out",
          titleVisible ? "opacity-100" : "pointer-events-none opacity-0",
        )}
      >
        {t("onboarding.welcomeTitle")}
      </h1>
      <Button
        type="button"
        onClick={onContinue}
        className={cn(
          "mt-8 min-w-36",
          "transition-opacity duration-200 ease-out",
          continueVisible ? "opacity-100" : "pointer-events-none opacity-0",
        )}
        aria-hidden={!continueVisible}
        tabIndex={continueVisible ? undefined : -1}
      >
        {t("onboarding.continue")}
      </Button>
    </div>
  );
}

/** Step 2: appearance (light/dark/system, translucency, language). Subscribed in place; App does not need to pass it down. */
function OnboardingAppearanceStep({
  headingId,
  settings,
  onSavePatch,
  onBack,
  onContinue,
}: {
  headingId?: string;
  settings: SettingsFormState;
  onSavePatch: (patch: Partial<SettingsFormState>) => Promise<boolean | void>;
  onBack: () => void;
  onContinue: () => void;
}) {
  const { t } = useTranslation();
  const { appearance, setAppearance } = useAppearance();
  return (
    <OnboardingStepShell
      headingId={headingId}
      contentLayout="centered"
      title={t("onboarding.appearanceTitle")}
      footer={
        <>
          <Button type="button" variant="outline" className="min-w-28" onClick={onBack}>
            {t("onboarding.back")}
          </Button>
          <Button type="button" className="min-w-28" onClick={onContinue}>
            {t("onboarding.continue")}
          </Button>
        </>
      }
    >
      <OnboardingAppearanceControls
        appearance={appearance}
        onAppearanceChange={setAppearance}
        settings={settings}
        onSavePatch={onSavePatch}
      />
    </OnboardingStepShell>
  );
}

/** Step 3: connect providers (skippable). */
function OnboardingConnectStep({
  headingId,
  modelsBusy,
  providerCatalog,
  onProviderConnect,
  onProviderModelsRefresh,
  onProviderManualModelsAdd,
  onProviderAuthBegin,
  onProviderAuthPoll,
  onProviderAuthCancel,
  onOpenExternalUrl,
  onBack,
  onContinue,
  onBottomFadeChange,
  pinnedBottomFade,
  freezeBottomFade = false,
}: {
  headingId?: string;
  modelsBusy: boolean;
  providerCatalog: readonly ProviderContributionSummaryDto[];
  onProviderConnect: (request: ProviderConnectRequest) => Promise<ProviderConnectResponse>;
  onProviderModelsRefresh: (
    request: ProviderModelsRefreshRequest,
    options?: { reportError?: boolean },
  ) => Promise<ProviderModelsRefreshResponse>;
  onProviderManualModelsAdd: (
    request: ProviderManualModelsAddRequest,
  ) => Promise<ProviderManualModelsAddResponse>;
  onProviderAuthBegin: (request: ProviderAuthBeginRequest) => Promise<ProviderAuthBeginResponse>;
  onProviderAuthPoll: (request: ProviderAuthPollRequest) => Promise<ProviderAuthPollResponse>;
  onProviderAuthCancel: (request: ProviderAuthCancelRequest) => Promise<{ ok: true }>;
  onOpenExternalUrl?: (url: string) => Promise<void>;
  onBack: () => void;
  onContinue: () => void;
  onBottomFadeChange?: (hasMoreBelow: boolean) => void;
  /** Restores the pre-exit bottom-edge fade visibility on exit remount. */
  pinnedBottomFade?: boolean;
  /** Freezes the bottom-edge fade during the exit animation; scroll listeners must not rewrite it. */
  freezeBottomFade?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <OnboardingStepShell
      headingId={headingId}
      title={t("onboarding.connectTitle")}
      footer={
        <>
          <Button type="button" variant="outline" className="min-w-28" onClick={onBack}>
            {t("onboarding.back")}
          </Button>
          <Button type="button" className="min-w-28" onClick={onContinue}>
            {t("onboarding.continue")}
          </Button>
        </>
      }
    >
      <OnboardingConnectControls
        modelsBusy={modelsBusy}
        providerCatalog={providerCatalog}
        onProviderConnect={onProviderConnect}
        onProviderModelsRefresh={onProviderModelsRefresh}
        onProviderManualModelsAdd={onProviderManualModelsAdd}
        onProviderAuthBegin={onProviderAuthBegin}
        onProviderAuthPoll={onProviderAuthPoll}
        onProviderAuthCancel={onProviderAuthCancel}
        onOpenExternalUrl={onOpenExternalUrl}
        onBottomFadeChange={onBottomFadeChange}
        pinnedBottomFade={pinnedBottomFade}
        freezeBottomFade={freezeBottomFade}
      />
    </OnboardingStepShell>
  );
}

/** Step 4: Attribution (optional, on by default). */
function OnboardingAttributionStep({
  headingId,
  settings,
  onSavePatch,
  onBack,
  onDone,
  doneBusy,
  doneError,
}: {
  headingId?: string;
  settings: SettingsFormState;
  onSavePatch: (patch: Partial<SettingsFormState>) => Promise<boolean | void>;
  onBack: () => void;
  onDone: () => void;
  doneBusy: boolean;
  doneError: string | null;
}) {
  const { t } = useTranslation();
  return (
    <OnboardingStepShell
      headingId={headingId}
      contentLayout="centered"
      title={t("onboarding.attributionTitle")}
      error={doneError}
      footer={
        <>
          <Button
            type="button"
            variant="outline"
            className="min-w-28"
            disabled={doneBusy}
            onClick={onBack}
          >
            {t("onboarding.back")}
          </Button>
          <Button
            type="button"
            className="min-w-28"
            disabled={doneBusy}
            aria-busy={doneBusy || undefined}
            onClick={onDone}
          >
            {t("onboarding.done")}
          </Button>
        </>
      }
    >
      <OnboardingAttributionControls settings={settings} onSavePatch={onSavePatch} />
    </OnboardingStepShell>
  );
}
