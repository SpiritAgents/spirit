import { Search } from "@spiritagent/icons/search";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  ChatGptAuthDialog,
  isChatGptOAuthProvider,
  useChatGptOAuthDialog,
} from "@/components/settings/models/chatgpt-auth-dialog";
import { ProviderConnectDialog } from "@/components/settings/models/provider-connect-dialog";
import { ProviderFeaturedSection } from "@/components/settings/models/provider-featured-section";
import {
  ProviderPickerRowButton,
  filterProviderRows,
  localizedProviderRows,
} from "@/components/settings/models/provider-picker-rows";
import { Input } from "@/components/ui/input";
import {
  DESKTOP_OVERLAY_LIST_FILTER_INPUT,
  DESKTOP_OVERLAY_LIST_FILTER_INPUT_SHELL,
} from "@/lib/desktop-chrome";
import { cn } from "@/lib/utils";
import type {
  AddModelRequest,
  AddProviderModelsRequest,
  DesktopProviderPickerPreset,
  PreviewModelsRequest,
  PreviewModelsResponse,
} from "@/types";

type OnboardingConnectControlsProps = {
  modelsBusy: boolean;
  modelsPreviewBusy: boolean;
  /** Preset picker rows from the host snapshot (list order + fallback labels). */
  providerPickerPresets: readonly DesktopProviderPickerPreset[];
  onAddModel: (request: AddModelRequest) => Promise<void>;
  onAddProviderModels: (request: AddProviderModelsRequest) => Promise<void>;
  onPreviewModels: (request: PreviewModelsRequest) => Promise<PreviewModelsResponse>;
  onBeginChatGptOAuth?: (
    request?: import("@spiritagent/api/types").BeginChatGptOAuthRequest,
  ) => Promise<import("@spiritagent/api/types").BeginChatGptOAuthResponse>;
  onCompleteChatGptOAuth?: (
    request: import("@spiritagent/api/types").CompleteChatGptOAuthRequest,
  ) => Promise<import("@spiritagent/api/types").CompleteChatGptOAuthResponse>;
  onCancelChatGptOAuth?: (
    request: import("@spiritagent/api/types").CancelChatGptOAuthRequest,
  ) => Promise<{ ok: true }>;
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
  modelsPreviewBusy,
  providerPickerPresets,
  onAddModel,
  onAddProviderModels,
  onPreviewModels,
  onBeginChatGptOAuth,
  onCompleteChatGptOAuth,
  onCancelChatGptOAuth,
  onOpenExternalUrl,
  onBottomFadeChange,
  pinnedBottomFade,
  freezeBottomFade = false,
}: OnboardingConnectControlsProps) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [connectDialogOpen, setConnectDialogOpen] = useState(false);
  /** Increments on each connection attempt in this session; used as ProviderConnectDialog's key to remount and reset the form. */
  const [connectTarget, setConnectTarget] = useState<{
    provider: string;
    session: number;
  } | null>(null);
  const chatGptAuth = useChatGptOAuthDialog({
    onBeginChatGptOAuth,
    onCompleteChatGptOAuth,
    onCancelChatGptOAuth,
  });
  const searchInputRef = useRef<HTMLInputElement>(null);
  const providerListRef = useRef<HTMLDivElement>(null);
  const [hasMoreBelow, setHasMoreBelow] = useState(() => pinnedBottomFade ?? false);
  const [scrollRoot, setScrollRoot] = useState<HTMLDivElement | null>(null);

  const filteredProviders = filterProviderRows(
    localizedProviderRows((key, options) => String(t(key, options)), providerPickerPresets),
    query,
  );
  const isProviderFiltering = query.trim().length > 0;
  const featuredProviders = filteredProviders.filter((row) => row.featured);
  const restProviders = filteredProviders.filter((row) => !row.featured);
  const showFeaturedProviders = !isProviderFiltering && featuredProviders.length > 0;
  const visibleProviders = isProviderFiltering ? filteredProviders : restProviders;

  const startConnect = (id: string) => {
    if (isChatGptOAuthProvider(id)) {
      chatGptAuth.start(id);
      return;
    }
    setConnectTarget((prev) => ({ provider: id, session: (prev?.session ?? 0) + 1 }));
    setConnectDialogOpen(true);
  };

  useEffect(() => {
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
      onBottomFadeChange?.(next);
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
  }, [filteredProviders.length, freezeBottomFade, onBottomFadeChange, scrollRoot]);

  return (
    <div className="flex min-h-0 w-full flex-1 flex-col items-center">
      <div className="w-full max-w-md shrink-0 px-2 pb-2">
        <div className={cn(DESKTOP_OVERLAY_LIST_FILTER_INPUT_SHELL, "relative")}>
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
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
            className={cn(DESKTOP_OVERLAY_LIST_FILTER_INPUT, "pl-8")}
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
          key={`${connectTarget.provider}-${connectTarget.session}`}
          provider={connectTarget.provider}
          providerPresets={providerPickerPresets}
          open={connectDialogOpen}
          onOpenChange={setConnectDialogOpen}
          busy={modelsBusy}
          previewBusy={modelsPreviewBusy}
          onAddModel={onAddModel}
          onAddProviderModels={onAddProviderModels}
          onPreviewModels={onPreviewModels}
        />
      ) : null}

      <ChatGptAuthDialog
        open={chatGptAuth.open}
        state={chatGptAuth.state}
        onClose={chatGptAuth.close}
        onRetry={chatGptAuth.retry}
        onOpenExternalUrl={onOpenExternalUrl}
      />
    </div>
  );
}
