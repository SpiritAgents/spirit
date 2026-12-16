"use client";

import { useEffect, useRef, useState } from "react";

import {
  CONNECTOR_LOGOS,
  CONNECTOR_LOGOS_BY_ID,
  type ConnectorLogoId,
} from "@/components/connector-logos";
import { protectBrandTokens } from "@/components/no-translate";
import { useLandingSectionInView } from "@/hooks/use-landing-section-in-view";
import { useI18n } from "@/i18n/provider";
import { pickNextConnectorOrder } from "@/lib/connector-rotation";
import { LANDING_FEATURE_FRAME_CLASS } from "@/lib/site-layout";
import { DISPLAY_HEADING_RHYTHM, FONT_WEIGHT_MEDIUM } from "@/lib/typography";
import { usePrefersReducedMotion } from "@/lib/use-media-query";
import { cn } from "@spiritagent/ui/cn";

const VISIBLE_SLOT_COUNT = 5;
const INITIAL_ORDER: readonly ConnectorLogoId[] = CONNECTOR_LOGOS.slice(0, VISIBLE_SLOT_COUNT).map(
  (item) => item.id,
);
const CONNECTOR_POOL: readonly ConnectorLogoId[] = CONNECTOR_LOGOS.map((item) => item.id);

const ROTATE_INTERVAL_MS = 4200;
const SLOT_STAGGER_MS = 110;
const EXIT_DURATION_MS = 300;
const ENTER_DELAY_OFFSET_MS = 180;
const ENTER_DURATION_MS = 380;
const WAVE_SETTLE_MS =
  (VISIBLE_SLOT_COUNT - 1) * SLOT_STAGGER_MS + ENTER_DELAY_OFFSET_MS + ENTER_DURATION_MS + 40;

type WaveState = {
  waveId: number;
  current: readonly ConnectorLogoId[];
  outgoing: readonly ConnectorLogoId[] | null;
};

const INITIAL_WAVE_STATE: WaveState = {
  waveId: 0,
  current: INITIAL_ORDER,
  outgoing: null,
};

export function LandingConnectorsScaffold() {
  const { messages } = useI18n();
  const { ref, inView } = useLandingSectionInView();
  const prefersReducedMotion = usePrefersReducedMotion();
  const [hovered, setHovered] = useState(false);
  const [wave, setWave] = useState<WaveState>(INITIAL_WAVE_STATE);
  const currentOrderRef = useRef<readonly ConnectorLogoId[]>(INITIAL_ORDER);

  useEffect(() => {
    currentOrderRef.current = wave.current;
  }, [wave.current]);

  const canAnimate = inView && !prefersReducedMotion && CONNECTOR_POOL.length > 1;
  const isSwapping = wave.outgoing !== null;

  // Let an in-flight wave finish settling smoothly even if the pointer enters mid-wave.
  useEffect(() => {
    if (!canAnimate || !isSwapping) {
      return;
    }

    const settleTimer = window.setTimeout(() => {
      setWave((prev) => (prev.outgoing ? { ...prev, outgoing: null } : prev));
    }, WAVE_SETTLE_MS);

    return () => {
      window.clearTimeout(settleTimer);
    };
  }, [canAnimate, isSwapping]);

  // Schedule the next rotation wave only when settled, in view, and not hovered.
  useEffect(() => {
    if (!canAnimate || isSwapping || hovered) {
      return;
    }

    const nextWaveTimer = window.setTimeout(() => {
      const previous = currentOrderRef.current;
      const next = pickNextConnectorOrder(CONNECTOR_POOL, previous, VISIBLE_SLOT_COUNT);
      currentOrderRef.current = next;

      setWave((prev) => ({
        waveId: prev.waveId + 1,
        current: next,
        outgoing: previous,
      }));
    }, ROTATE_INTERVAL_MS);

    return () => {
      window.clearTimeout(nextWaveTimer);
    };
  }, [canAnimate, isSwapping, hovered]);

  const displayedWave: WaveState = prefersReducedMotion
    ? INITIAL_WAVE_STATE
    : inView
      ? wave
      : { ...wave, outgoing: null };

  return (
    <section
      id="connectors"
      className="relative scroll-mt-(--site-nav-height) overflow-hidden bg-background"
      aria-label={messages.landing.connectors.sectionAria}
    >
      <div
        ref={ref}
        className={`${LANDING_FEATURE_FRAME_CLASS} mx-auto flex flex-col items-center py-28 text-center sm:py-32 lg:py-40`}
      >
        <div className="max-w-2xl space-y-4">
          <h2
            className={`text-[2.2rem] ${DISPLAY_HEADING_RHYTHM} ${FONT_WEIGHT_MEDIUM} text-foreground sm:text-[2.9rem]`}
          >
            {messages.landing.connectors.featureHeading[0]}
            <br />
            {messages.landing.connectors.featureHeading[1]}
          </h2>
          <p className="mx-auto max-w-[34rem] text-pretty text-[1.05rem] leading-relaxed text-foreground/66 sm:text-[1.15rem]">
            {protectBrandTokens(messages.landing.connectors.featureBody)}
          </p>
        </div>

        <ul
          onMouseEnter={() => setHovered(true)}
          onMouseLeave={() => setHovered(false)}
          className="mt-14 grid w-full max-w-[17rem] grid-cols-2 items-center justify-items-center gap-x-10 gap-y-12 sm:mt-16 md:max-w-3xl md:grid-cols-5 md:gap-x-8 md:gap-y-0 lg:mt-20"
          aria-label={messages.landing.connectors.sectionAria}
        >
          {displayedWave.current.map((currentId, slotIndex) => {
            const currentMeta = CONNECTOR_LOGOS_BY_ID[currentId];
            const outgoingId = displayedWave.outgoing?.[slotIndex] ?? null;
            const outgoingMeta = outgoingId ? CONNECTOR_LOGOS_BY_ID[outgoingId] : null;
            const CurrentLogo = currentMeta.Logo;
            const OutgoingLogo = outgoingMeta?.Logo ?? null;
            const isSwapping = outgoingMeta !== null;
            const staggerDelayMs = slotIndex * SLOT_STAGGER_MS;

            return (
              <li
                key={slotIndex}
                className={cn(
                  "relative flex size-16 items-center justify-center sm:size-[4.5rem] lg:size-20",
                  slotIndex === 4 && "hidden md:flex",
                )}
              >
                {OutgoingLogo ? (
                  <span
                    key={`out-${displayedWave.waveId}-${slotIndex}`}
                    aria-hidden
                    className="pointer-events-none absolute inset-0 flex items-center justify-center"
                    style={{
                      animation: `spirit-connector-logo-out ${EXIT_DURATION_MS}ms cubic-bezier(0.4, 0, 1, 1) ${staggerDelayMs}ms both`,
                    }}
                  >
                    <OutgoingLogo className="size-full" />
                  </span>
                ) : null}

                <span
                  key={`cur-${slotIndex}-${currentId}`}
                  role="img"
                  aria-label={currentMeta.name}
                  title={currentMeta.name}
                  className="absolute inset-0 flex items-center justify-center"
                  style={
                    isSwapping
                      ? {
                          animation: `spirit-connector-logo-in ${ENTER_DURATION_MS}ms cubic-bezier(0.22, 1, 0.36, 1) ${staggerDelayMs + ENTER_DELAY_OFFSET_MS}ms both`,
                        }
                      : undefined
                  }
                >
                  <CurrentLogo className="size-full" />
                </span>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
