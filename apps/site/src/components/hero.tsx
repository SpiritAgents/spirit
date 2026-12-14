"use client";

import { Fragment, useState } from "react";

import { LandingVisibleDesktopWindow } from "@/components/landing-visible-desktop-window";
import { SiteGradientBackground } from "@/components/site-gradient-background";
import { SpiritDownloadButton } from "@/components/spirit-download-button";
import { useI18n } from "@/i18n/provider";
import {
  DEFAULT_HERO_DESKTOP_VARIANT,
  HERO_DESKTOP_VARIANTS,
  isHeroDesignModeVariant,
  type HeroDesktopVariant,
} from "@/lib/hero-desktop-variant";
import {
  HERO_DESKTOP_WINDOW_FRAME_CLASS,
  LANDING_DESKTOP_WINDOW_VIEWPORT_CLASS,
  SITE_FRAME_CLASS,
} from "@/lib/site-layout";
import { SpiritDesktopWindow } from "./spirit-desktop-window";
import { FONT_WEIGHT_MEDIUM } from "@/lib/typography";
import { cn } from "@spiritagent/ui/cn";

export function Hero() {
  const { messages } = useI18n();
  const [heroVariant, setHeroVariant] = useState<HeroDesktopVariant>(DEFAULT_HERO_DESKTOP_VARIANT);
  const heroShowsDesignModeWindow = isHeroDesignModeVariant(heroVariant);

  return (
    <section
      id="site-hero"
      className="relative min-h-dvh w-full bg-background"
      aria-label={messages.hero.sectionAria}
    >
      <div className="relative z-10 flex justify-center pt-28 sm:pt-36 lg:pt-48">
        <div className={`${SITE_FRAME_CLASS} @container flex flex-col gap-10 sm:gap-14 lg:gap-18`}>
          <div className="w-full space-y-5 text-start">
            <h1
              id="site-hero-title"
              className={`text-[2.75rem] leading-[1.01] ${FONT_WEIGHT_MEDIUM} tracking-[-0.045em] text-foreground sm:text-[3.5rem]`}
            >
              {messages.hero.headline.split("\n").map((line, index) => (
                <Fragment key={index}>
                  {index > 0 ? (
                    <>
                      {" "}
                      <br />
                    </>
                  ) : null}
                  {line}
                </Fragment>
              ))}
            </h1>
            <p className="text-pretty text-[1.05rem] leading-snug text-foreground/74 sm:max-w-[50%] sm:text-[1.2rem]">
              {messages.hero.tagline}
            </p>
            <div className="flex flex-wrap items-center justify-between gap-4">
              <SpiritDownloadButton
                downloadVariant="platform"
                className="h-10 gap-1.5 px-5 text-[15px]"
                iconClassName="size-3.5"
              />
              <div
                role="group"
                aria-label={messages.hero.previewModeAria}
                className="inline-flex h-10 items-center rounded-full border border-foreground/10 bg-foreground/[0.03] p-1 dark:border-white/12 dark:bg-white/[0.04]"
              >
                {HERO_DESKTOP_VARIANTS.map((variant) => {
                  const active = heroVariant === variant;
                  const label =
                    variant === "designMode"
                      ? messages.hero.previewModeDesign
                      : messages.hero.previewModeAgent;
                  return (
                    <button
                      key={variant}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setHeroVariant(variant)}
                      className={cn(
                        "h-8 cursor-pointer rounded-full px-3.5 text-[13px] transition-colors",
                        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                        active
                          ? "bg-background font-medium text-foreground shadow-xs dark:bg-foreground/14"
                          : "text-foreground/65 hover:text-foreground",
                      )}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
          <div
            className={`relative overflow-hidden rounded-[4px] bg-background ${HERO_DESKTOP_WINDOW_FRAME_CLASS}`}
          >
            <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden>
              <SiteGradientBackground className="absolute inset-0 block h-full w-full" />
            </div>
            <div className="relative z-10 flex h-full min-h-0 flex-col p-5 sm:p-6">
              {heroShowsDesignModeWindow ? (
                <LandingVisibleDesktopWindow
                  demoVariant="designMode"
                  initialWorkspaceToolsOpen
                  initialSessionKey="design"
                  useTranslucency
                  heroBaseTone
                  className="relative z-10 min-h-0 w-full max-w-none flex-1"
                  viewportClassName="flex h-full min-h-0 flex-1 flex-col"
                />
              ) : (
                <SpiritDesktopWindow
                  className="relative z-10 min-h-0 w-full max-w-none flex-1"
                  viewportClassName={LANDING_DESKTOP_WINDOW_VIEWPORT_CLASS}
                  useTranslucency
                  heroBaseTone
                />
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
