"use client";

import { Fragment } from "react";

import { SiteGradientBackground } from "@/components/site-gradient-background";
import { SpiritDownloadButton } from "@/components/spirit-download-button";
import { useI18n } from "@/i18n/provider";
import {
  HERO_DESKTOP_WINDOW_FRAME_CLASS,
  LANDING_DESKTOP_WINDOW_VIEWPORT_CLASS,
  SITE_FRAME_CLASS,
} from "@/lib/site-layout";
import { PAGE_TITLE_CLASS } from "@/lib/typography";
import { SpiritDesktopWindow } from "./spirit-desktop-window";

function renderHeadlineLine(line: string) {
  const phrase = "任意模型。";
  if (!line.endsWith(phrase)) return line;

  return (
    <>
      {line.slice(0, -phrase.length)}
      <span className="whitespace-nowrap">{phrase}</span>
    </>
  );
}

export function Hero() {
  const { messages } = useI18n();

  return (
    <section
      id="site-hero"
      className="relative min-h-dvh w-full bg-background"
      aria-label={messages.hero.sectionAria}
    >
      <div className="relative z-10 flex justify-center pt-28 sm:pt-36 lg:pt-48">
        <div className={`${SITE_FRAME_CLASS} @container flex flex-col gap-10 sm:gap-14 lg:gap-18`}>
          <div className="w-full space-y-6 text-start sm:space-y-7">
            <h1 id="site-hero-title" className={PAGE_TITLE_CLASS}>
              {messages.hero.headline.split("\n").map((line, index) => (
                <Fragment key={index}>
                  {index > 0 ? (
                    <>
                      {" "}
                      <br />
                    </>
                  ) : null}
                  {renderHeadlineLine(line)}
                </Fragment>
              ))}
            </h1>
            <div>
              <SpiritDownloadButton
                downloadVariant="platform"
                className="h-10 gap-1.5 px-5 text-[15px]"
                iconClassName="size-3.5"
              />
            </div>
          </div>
          {/* Bleed by the inner padding so the visible window aligns with the site frame. */}
          <div
            className={`relative -mx-4 overflow-hidden rounded-[4px] bg-background sm:-mx-6 ${HERO_DESKTOP_WINDOW_FRAME_CLASS}`}
          >
            <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden>
              <SiteGradientBackground className="absolute inset-0 block h-full w-full" />
            </div>
            <div className="relative z-10 flex h-full min-h-0 flex-col px-4 py-5 sm:p-6">
              <SpiritDesktopWindow
                className="relative z-10 min-h-0 w-full max-w-none flex-1"
                viewportClassName={LANDING_DESKTOP_WINDOW_VIEWPORT_CLASS}
                initialSessionKey="new"
                initialWorkspaceToolsOpen={false}
                demoPlaybackActive={false}
                useTranslucency
                heroBaseTone
              />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
