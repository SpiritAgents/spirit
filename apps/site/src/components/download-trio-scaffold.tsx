"use client";

import { ArrowUpRight } from "lucide-react";
import { useState, useSyncExternalStore } from "react";

import { LandingFeatureDemoBox } from "@/components/landing-feature-demo-box";
import { DownloadCliTerminalPreview } from "@/components/download-cli-terminal-preview";
import { DownloadCopyInstallButton } from "@/components/download-copy-install-button";
import { SpiritDesktopWindow } from "@/components/spirit-desktop-window";
import { SpiritDownloadButton } from "@/components/spirit-download-button";
import { Button } from "@spiritagent/ui/button";
import { useI18n } from "@/i18n/provider";
import { SPIRIT_RELEASES_URL } from "@/lib/github-links";
import {
  LANDING_FEATURE_FRAME_CLASS,
  LANDING_TRIO_DEMO_BOX_FRAME_CLASS,
  LANDING_TRIO_GRID_CLASS,
} from "@/lib/site-layout";
import {
  defaultSpiritCliShell,
  resolveSpiritCliInstallCommandForShell,
  type SpiritCliShell,
} from "@/lib/spirit-cli-install-command";
import { SPIRIT_DESKTOP_DOWNLOAD_OPTIONS } from "@/lib/spirit-download-urls";
import { FONT_WEIGHT_MEDIUM } from "@/lib/typography";
import { cn } from "@spiritagent/ui/cn";

const CLI_SHELL_OPTIONS: readonly { id: SpiritCliShell; label: string }[] = [
  { id: "unix", label: "macOS / Linux" },
  { id: "powershell", label: "Windows (PowerShell)" },
];

export function DownloadTrioScaffold() {
  const { messages } = useI18n();
  const copy = messages.download;
  const detectedCliShell = useSyncExternalStore(
    () => () => {},
    () => defaultSpiritCliShell("auto"),
    () => "unix" as SpiritCliShell,
  );
  const [selectedCliShell, setSelectedCliShell] = useState<SpiritCliShell | null>(null);
  const activeCliShell = selectedCliShell ?? detectedCliShell;
  const cliCommand = resolveSpiritCliInstallCommandForShell(activeCliShell);

  const items = [
    {
      id: "desktop",
      title: copy.desktop,
      demo: "desktop" as const,
    },
    {
      id: "cli",
      title: copy.cli,
      demo: "cli" as const,
    },
    {
      id: "acp",
      title: copy.acp,
      demo: null,
    },
  ];

  return (
    <section
      id="download-channels"
      className="relative overflow-hidden bg-background"
      aria-label={copy.sectionAria}
    >
      <div
        className={`${LANDING_FEATURE_FRAME_CLASS} mx-auto flex flex-col pb-28 pt-6 sm:pb-32 sm:pt-8 lg:pb-40`}
      >
        <div className={LANDING_TRIO_GRID_CLASS}>
          {items.map((item) => (
            <article key={item.id} className="flex min-w-0 flex-col gap-4 sm:gap-5">
              {item.demo === "desktop" ? (
                <LandingFeatureDemoBox
                  frameClassName={LANDING_TRIO_DEMO_BOX_FRAME_CLASS}
                  innerClassName="overflow-hidden"
                >
                  {/* Uniform scale: nestedPreview only shrinks type, leaving sidebar full-width. */}
                  <div className="pointer-events-none absolute top-5 left-5 h-[182%] w-[182%] origin-top-left scale-[0.55] select-none sm:top-6 sm:left-6">
                    <SpiritDesktopWindow
                      useTranslucency
                      heroBaseTone
                      demoStaticSnapshot="defaultEnd"
                      demoPlaybackActive={false}
                      initialWorkspaceToolsOpen={false}
                      className="h-full min-h-0 w-full"
                      viewportClassName="flex h-full min-h-0 flex-1 flex-col"
                    />
                  </div>
                </LandingFeatureDemoBox>
              ) : item.demo === "cli" ? (
                <LandingFeatureDemoBox
                  frameClassName={LANDING_TRIO_DEMO_BOX_FRAME_CLASS}
                  innerClassName="overflow-hidden"
                >
                  <DownloadCliTerminalPreview className="pointer-events-none select-none" />
                </LandingFeatureDemoBox>
              ) : (
                <LandingFeatureDemoBox frameClassName={LANDING_TRIO_DEMO_BOX_FRAME_CLASS}>
                  <p className="flex h-full items-center justify-center text-2xl text-foreground/45 sm:text-3xl">
                    {copy.inReview}
                  </p>
                </LandingFeatureDemoBox>
              )}

              <div className="flex w-full min-w-0 flex-col items-start gap-3">
                <h2
                  className={`text-[1.35rem] leading-[1.06] ${FONT_WEIGHT_MEDIUM} tracking-[-0.04em] text-foreground sm:text-[1.5rem]`}
                >
                  {item.title}
                </h2>
                {item.demo === "desktop" ? (
                  <>
                    <SpiritDownloadButton
                      downloadVariant="platform"
                      className="h-9 gap-1.5 px-4 text-[13px]"
                      iconClassName="size-3.5"
                    />
                    <div
                      role="group"
                      aria-label={copy.otherDownloadsAria}
                      className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-foreground/65"
                    >
                      {SPIRIT_DESKTOP_DOWNLOAD_OPTIONS.map((option) => (
                        <a
                          key={option.id}
                          href={option.url}
                          rel="noopener noreferrer"
                          className="rounded-xs underline-offset-4 transition-colors hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                        >
                          {option.label}
                        </a>
                      ))}
                      <a
                        href={SPIRIT_RELEASES_URL}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-0.5 rounded-xs underline-offset-4 transition-colors hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                      >
                        {copy.allReleases}
                        <ArrowUpRight className="size-3 shrink-0" aria-hidden strokeWidth={1.75} />
                      </a>
                    </div>
                  </>
                ) : item.demo === "cli" ? (
                  <>
                    <DownloadCopyInstallButton
                      command={cliCommand}
                      className="h-9 max-w-full gap-1.5 px-4 text-[13px]"
                    />
                    <div
                      role="group"
                      aria-label={copy.cliPlatformAria}
                      className="inline-flex flex-wrap items-center gap-1.5 text-xs"
                    >
                      {CLI_SHELL_OPTIONS.map((option) => {
                        const selected = activeCliShell === option.id;
                        return (
                          <button
                            key={option.id}
                            type="button"
                            aria-pressed={selected}
                            onClick={() => setSelectedCliShell(option.id)}
                            className={cn(
                              "cursor-pointer rounded-full px-2.5 py-1 transition-colors",
                              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                              selected
                                ? "bg-foreground/[0.08] font-medium text-foreground dark:bg-foreground/12"
                                : "text-foreground/65 hover:bg-foreground/[0.04] hover:text-foreground",
                            )}
                          >
                            {option.label}
                          </button>
                        );
                      })}
                    </div>
                  </>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    disabled
                    className={cn(
                      "h-9 rounded-full border border-foreground/12 bg-foreground/10 px-4 text-[13px] text-foreground/50",
                      "disabled:opacity-60",
                    )}
                  >
                    {copy.comingSoonJoke}
                  </Button>
                )}
              </div>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
