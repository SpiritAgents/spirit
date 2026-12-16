import { Search } from "@spiritagent/icons/search";
import { useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { ProviderConnectDialog } from "@/components/settings/models/provider-connect-dialog";
import { ProviderFeaturedSection } from "@/components/settings/models/provider-featured-section";
import {
  ProviderPickerRowButton,
  filterProviderRows,
  providerRowsFromCatalog,
} from "@/components/settings/models/provider-picker-rows";
import { Input } from "@spiritagent/ui/input";
import {
  DESKTOP_OVERLAY_LIST_FILTER_INPUT,
  DESKTOP_OVERLAY_LIST_FILTER_INPUT_SHELL,
} from "@/lib/desktop-chrome";
import { contributionSelectionKey } from "@/lib/provider-model-profiles";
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

type OnboardingConnectControlsProps = {
  modelsBusy: boolean;
  /** Provider contributions from Daemon `provider.listCatalog` (localized + inline SVG icons). */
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
  onBottomFadeChange?: (hasMoreBelow: boolean) => void;
  pinnedBottomFade?: boolean;
  freezeBottomFade?: boolean;
};

/**
 * OOBE connect-providers step content: pinned search at the top + full provider list (the whole
 * page scrolls in a ScrollArea); clicking a row opens the ProviderConnectDialog shared with the
 * settings page; connecting or not does not affect completing the wizard.
 */
export function OnboardingConnectControls({
  modelsBusy,
  providerCatalog,
  onProviderConnect,
  onProviderModelsRefresh,
  onProviderManualModelsAdd,
  onProviderAuthBegin,
  onProviderAuthPoll,
  onProviderAuthCancel,
  onOpenExternalUrl,
  onBottomFadeChange,
  pinnedBottomFade,
  freezeBottomFade = false,
}: OnboardingConnectControlsProps) {
  const { t, i18n } = useTranslation();
  const [query, setQuery] = useState("");
  const [connectDialogOpen, setConnectDialogOpen] = useState(false);
  /** Increments on each connection attempt in this session; used as ProviderConnectDialog's key to remount and reset the form. */
  const [connectTarget, setConnectTarget] = useState<{
    contribution: ProviderContributionSummaryDto;
    session: number;
  } | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const providerListRef = useRef<HTMLDivElement>(null);
  const [hasMoreBelow, setHasMoreBelow] = useState(() => pinnedBottomFade ?? false);
  const [scrollRoot, setScrollRoot] = useState<HTMLDivElement | null>(null);
  const lastReportedBottomFadeRef = useRef<boolean | null>(null);
  const notifyBottomFadeChange = useEffectEvent((next: boolean) => {
    onBottomFadeChange?.(next);
  });

  const filteredProviders = filterProviderRows(
    providerRowsFromCatalog(providerCatalog, i18n.resolvedLanguage ?? i18n.language),
    query,
  );
  const isProviderFiltering = query.trim().length > 0;
  const featuredProviders = filteredProviders.filter((row) => row.featured);
  const restProviders = filteredProviders.filter((row) => !row.featured);
  const showFeaturedProviders = !isProviderFiltering && featuredProviders.length > 0;
  const visibleProviders = isProviderFiltering ? filteredProviders : restProviders;

  const startConnect = (contribution: ProviderContributionSummaryDto) => {
    setConnectTarget((prev) => ({ contribution, session: (prev?.session ?? 0) + 1 }));
    setConnectDialogOpen(true);
  };

  useLayoutEffect(() => {
    if (freezeBottomFade) {
      return;
    }
    const viewport = scrollRoot?.querySelector<HTMLElement>("[data-radix-scroll-area-viewport]");
    if (!viewport) {
      return;
    }
    const update = () => {
      const next =
        filteredProviders.length > 0 &&
        viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight > 1;
      setHasMoreBelow(next);
      if (lastReportedBottomFadeRef.current !== next) {
        lastReportedBottomFadeRef.current = next;
        notifyBottomFadeChange(next);
      }
    };
    update();
    viewport.addEventListener("scroll", update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(viewport);
    if (viewport.firstElementChild) {
      observer.observe(viewport.firstElementChild);
    }
    return () => {
      viewport.removeEventListener("scroll", update);
      observer.disconnect();
    };
  }, [filteredProviders.length, freezeBottomFade, scrollRoot]);

  return (
    <div className="flex min-h-0 w-full flex-1 flex-col items-center">
      <div className="w-full max-w-md shrink-0 px-2 pb-2">
        <div className={cn(DESKTOP_OVERLAY_LIST_FILTER_INPUT_SHELL, "relative")}>
          <Search
            className="pointer-events-none absolute top-1/2 start-2.5 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden
            strokeWidth={1.75}
          />
          <Input
            ref={searchInputRef}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "ArrowDown") {
                return;
              }
              event.preventDefault();
              providerListRef.current?.querySelector<HTMLElement>("button")?.focus();
            }}
            placeholder={t("common.search")}
            autoComplete="off"
            className={cn(DESKTOP_OVERLAY_LIST_FILTER_INPUT, "ps-8")}
          />
        </div>
      </div>
      <ProviderFeaturedSection
        label={t("marketplace.featured")}
        rows={showFeaturedProviders ? featuredProviders : []}
        className="-mx-8 min-h-0 w-[calc(100%+4rem)] flex-1"
        listClassName={cn(
          "mx-auto w-full max-w-md px-1 pb-4",
          showFeaturedProviders ? "pt-5" : "pt-2",
        )}
        listRef={providerListRef}
        onListKeyDownCapture={(event) => {
          if (event.key !== "ArrowUp") {
            return;
          }
          const firstButton = providerListRef.current?.querySelector("button");
          if (firstButton && event.target === firstButton) {
            event.preventDefault();
            event.stopPropagation();
            searchInputRef.current?.focus();
          }
        }}
        type="auto"
        hasMoreBelow={hasMoreBelow}
        animateFade={!freezeBottomFade}
        onScrollRootChange={setScrollRoot}
        onSelect={startConnect}
      >
        {filteredProviders.length === 0 ? (
          <p className="px-2 py-6 text-center text-sm text-muted-foreground">
            {t("app.noMatches")}
          </p>
        ) : (
          visibleProviders.map((row) => (
            <ProviderPickerRowButton key={row.id} row={row} onSelect={startConnect} />
          ))
        )}
      </ProviderFeaturedSection>

      {connectTarget !== null ? (
        <ProviderConnectDialog
          key={`${contributionSelectionKey(connectTarget.contribution)}-${connectTarget.session}`}
          contribution={
            providerCatalog.find(
              (item) =>
                contributionSelectionKey(item) ===
                contributionSelectionKey(connectTarget.contribution),
            ) ?? connectTarget.contribution
          }
          open={connectDialogOpen}
          onOpenChange={setConnectDialogOpen}
          busy={modelsBusy}
          onProviderConnect={onProviderConnect}
          onProviderModelsRefresh={onProviderModelsRefresh}
          onProviderManualModelsAdd={onProviderManualModelsAdd}
          onProviderAuthBegin={onProviderAuthBegin}
          onProviderAuthPoll={onProviderAuthPoll}
          onProviderAuthCancel={onProviderAuthCancel}
          onOpenExternalUrl={onOpenExternalUrl}
        />
      ) : null}
    </div>
  );
}
