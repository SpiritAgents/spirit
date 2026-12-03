import { Globe } from "@spiritagent/icons/globe";
import { Search } from "@spiritagent/icons/search";
import { ChevronDown } from "@spiritagent/icons/chevron-down";
import { LoaderCircle } from "@spiritagent/icons/loader-circle";
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentRef,
  type CSSProperties,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";

import { Blocks, Folder, Sparkles, Store } from "lucide-react";

import { MarketplaceAddSourceDialog } from "@/components/marketplace-add-source-dialog";
import { MarketplaceCatalogSection } from "@/components/marketplace-catalog-section";
import { MarketplaceDetailView } from "@/components/marketplace-detail-view";
import { MarketplaceInstalledExtensionActions } from "@/components/marketplace-installed-extension-actions";
import { MarketplaceSourceTab } from "@/components/marketplace-source-tab";
import { AlertDialog } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { EmptyCard } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Toggle } from "@/components/ui/toggle";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  RovingFocusAction,
  RovingFocusGrid,
  RovingFocusGroup,
  RovingFocusItem,
} from "@/components/ui/roving-focus-group";
import { scrollAreaViewport, useStickyHeaderPinned } from "@/hooks/use-sticky-header-pinned";
import {
  DESKTOP_FORM_INPUT_INNER,
  DESKTOP_OVERLAY_LIST_FILTER_INPUT_SHELL,
} from "@/lib/desktop-chrome";
import {
  CONVERSATION_GUTTER_X,
  CONVERSATION_MESSAGE_LIST_MAX_W,
} from "@/lib/conversation-layout-constants";
import { DESKTOP_PAGE_TITLE_CLASS } from "@/lib/desktop-typography";
import { fileToBase64 } from "@/lib/file-to-base64";
import { groupMarketplaceEntriesByCategory } from "@/lib/marketplace-category-sections";
import { filterVisibleMarketplaceSources } from "@/lib/marketplace-source-visibility";
import { topScrollFadeMaskStyle } from "@/lib/mask-styles";
import { runAfterRadixOverlayClose } from "@/lib/overlay-motion";
import { useScrollTopBandOcclusion } from "@/lib/scroll-top-band-occlusion";
import { cn } from "@/lib/utils";
import type {
  AddMarketplaceSourceRequest,
  DeleteExtensionRequest,
  DesktopMarketplaceCatalogEntry,
  DesktopMarketplaceInstallResult,
  DesktopMarketplaceReviewStatus,
  DesktopExtensionAuthorization,
  InvokeExtensionActionRequest,
  DesktopMarketplaceSource,
  DesktopMarketplaceUpdateResult,
  ImportExtensionRequest,
  ProviderContributionSummaryDto,
  RemoveMarketplaceSourceRequest,
  SetExtensionEnabledRequest,
  UpdateExtensionRequest,
} from "@/types";

/**
 * Move a DOM host element between slots without disconnecting it when already in the document,
 * preserving active Input focus, caret/selection, IME composition, and open popover triggers.
 */
function moveHeaderPortalHost(target: Element, host: Element): void {
  if (host.parentNode === target) {
    return;
  }
  const atomicTarget = target as Element & {
    moveBefore?: (node: Node, child: Node | null) => void;
  };
  if (host.isConnected && typeof atomicTarget.moveBefore === "function") {
    atomicTarget.moveBefore(host, null);
    return;
  }
  target.appendChild(host);
}

export function reviewStatusBadgeVariant(status: DesktopMarketplaceReviewStatus) {
  if (status === "verified") {
    return "secondary" as const;
  }
  if (status === "revoked") {
    return "destructive" as const;
  }
  return "outline" as const;
}

/** Pending review-gate confirmation for an install / update / import action. */
type ReviewGateTarget = {
  extensionId: string;
  displayName: string;
  reviewStatus: DesktopMarketplaceReviewStatus;
  retry: (reviewAcknowledged: true) => Promise<void>;
};

type MarketplaceViewProps = {
  revealRequest?: { extensionId: string; nonce: number } | null;
  snapshot: {
    marketplaceSources?: DesktopMarketplaceSource[];
    marketplaceCatalogs?: Record<string, DesktopMarketplaceCatalogEntry[]>;
    marketplaceCatalogAll?: DesktopMarketplaceCatalogEntry[];
    marketplaceWarnings?: string[];
    extensionsLoading?: boolean;
  } | null;
  /** Provider contributions from Daemon `provider.listCatalog`, used for provider contribution groups and hiding provider-instance auth actions. */
  providerCatalog?: readonly ProviderContributionSummaryDto[];
  extensionsBusy: boolean;
  onImportExtension: (request: ImportExtensionRequest) => Promise<void>;
  onInstallMarketplaceExtension: (request: {
    name: string;
    marketplace?: string;
    reviewAcknowledged?: boolean;
  }) => Promise<DesktopMarketplaceInstallResult>;
  onUpdateExtension: (request: UpdateExtensionRequest) => Promise<DesktopMarketplaceUpdateResult>;
  onAddMarketplaceSource: (request: AddMarketplaceSourceRequest) => Promise<{ sourceId: string }>;
  onRemoveMarketplaceSource: (request: RemoveMarketplaceSourceRequest) => Promise<void>;
  onPickMarketplaceDirectory: () => Promise<string | null>;
  onDeleteExtension: (request: DeleteExtensionRequest) => Promise<void>;
  onSetExtensionEnabled: (request: SetExtensionEnabledRequest) => Promise<void>;
  onInvokeExtensionAction?: (request: InvokeExtensionActionRequest) => Promise<unknown>;
  supportsExtensionActions?: boolean;
  /** "Generate Extension": returns to the conversation surface and inserts a create-extension chip. */
  onGenerateExtensionNavigate?: () => void;
  extensionsInstalling?: boolean;
  /** Windows Mica / macOS Vibrancy: forwarded to the detail view's top bar. */
  useTranslucency?: boolean;
};

export function MarketplaceView({
  revealRequest,
  snapshot,
  providerCatalog,
  extensionsBusy,
  onImportExtension,
  onInstallMarketplaceExtension,
  onUpdateExtension,
  onAddMarketplaceSource,
  onRemoveMarketplaceSource,
  onPickMarketplaceDirectory,
  onDeleteExtension,
  onSetExtensionEnabled,
  onInvokeExtensionAction,
  supportsExtensionActions = false,
  onGenerateExtensionNavigate,
  extensionsInstalling = false,
  useTranslucency = false,
}: MarketplaceViewProps) {
  const { t, i18n } = useTranslation();
  const [searchText, setSearchText] = useState("");
  // "all" is a UI-level pseudo source: the merged view over every added marketplace.
  const [activeSourceId, setActiveSourceId] = useState("all");
  const [uninstallTarget, setUninstallTarget] = useState<DesktopMarketplaceCatalogEntry | null>(
    null,
  );
  const [uninstallDialogOpen, setUninstallDialogOpen] = useState(false);
  /** null = list; non-null = that extension's detail page once a catalog lists it */
  const [detailExtensionId, setDetailExtensionId] = useState<string | null>(null);
  const [handledRevealNonce, setHandledRevealNonce] = useState<number | null>(null);
  if (revealRequest && revealRequest.nonce !== handledRevealNonce) {
    setHandledRevealNonce(revealRequest.nonce);
    setDetailExtensionId(revealRequest.extensionId);
  }
  const [addSourceOpen, setAddSourceOpen] = useState(false);
  const [reviewGate, setReviewGate] = useState<ReviewGateTarget | null>(null);
  const [reviewGateOpen, setReviewGateOpen] = useState(false);
  const [removeSourceTarget, setRemoveSourceTarget] = useState<DesktopMarketplaceSource | null>(
    null,
  );
  const [removeSourceDialogOpen, setRemoveSourceDialogOpen] = useState(false);
  /** Install / update in flight for these catalog ids; other rows stay clickable. */
  const [installBusyIds, setInstallBusyIds] = useState<ReadonlySet<string>>(() => new Set());
  const inputRef = useRef<HTMLInputElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  // MarketplaceView mounts when navigation lands on this page, the same moment
  // the session page moves focus into the Composer. The control that opened the
  // page still holds DOM focus, so schedule the search field the same way: a
  // microtask for the current turn, then a frame in case a later effect moves
  // focus back. Cleanup covers Strict Mode's remount, which would otherwise
  // leave the first schedule pointing at a detached input.
  useLayoutEffect(() => {
    const input = searchInputRef.current;
    if (!input) {
      return;
    }
    let cancelled = false;
    const focus = () => {
      if (cancelled || !input.isConnected) {
        return;
      }
      input.focus({ preventScroll: true });
    };
    queueMicrotask(focus);
    const frame = requestAnimationFrame(focus);
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
    };
  }, []);
  const [listScrollRoot, setListScrollRoot] = useState<ComponentRef<typeof ScrollArea> | null>(
    null,
  );
  const [headerElement, setHeaderElement] = useState<HTMLDivElement | null>(null);
  const [headerPortalHost] = useState<HTMLDivElement | null>(() =>
    typeof document !== "undefined" ? document.createElement("div") : null,
  );
  const inFlowHeaderSlotRef = useRef<HTMLDivElement | null>(null);
  const overlayHeaderSlotRef = useRef<HTMLDivElement | null>(null);
  const stickySentinelRef = useRef<HTMLDivElement>(null);
  const getListScrollViewport = useCallback(
    () => scrollAreaViewport(listScrollRoot),
    [listScrollRoot],
  );
  const sources = useMemo(() => snapshot?.marketplaceSources ?? [], [snapshot?.marketplaceSources]);
  const catalogs = snapshot?.marketplaceCatalogs ?? {};
  // Internal-source tabs hide while their catalog is empty; the All tab shows
  // exactly when any tab shows, so an all-empty marketplace hides the tab bar.
  const visibleSources = filterVisibleMarketplaceSources(sources, catalogs);
  const showAll = visibleSources.length > 0;
  const activeTabVisible =
    activeSourceId === "all"
      ? showAll
      : visibleSources.some((source) => source.id === activeSourceId);
  const resolvedActiveSourceId = activeTabVisible ? activeSourceId : "all";
  // Per-source catalogs and the merged All catalog arrive display-name sorted
  // from the host; the view never re-sorts. Each entry keeps its
  // <sourceId>/<name> identity.
  const catalog =
    resolvedActiveSourceId === "all"
      ? (snapshot?.marketplaceCatalogAll ?? [])
      : (catalogs[resolvedActiveSourceId] ?? []);
  // HTTP registries cannot serve directory content, so local-path artifacts are
  // listed but not installable there; the CLI surfaces the same rule as an
  // install-time error.
  const isInstallUnsupported = (item: DesktopMarketplaceCatalogEntry) =>
    item.artifactKind === "local" &&
    sources.find((source) => source.id === item.sourceId)?.kind === "http-index";
  const detailItem = detailExtensionId
    ? (catalog.find((item) => item.id === detailExtensionId) ??
      Object.values(catalogs)
        .flat()
        .find((item) => item.id === detailExtensionId))
    : undefined;
  // A reveal can name an extension no catalog lists (or lists yet); the list stays up until
  // it appears.
  const detailOpen = detailItem !== undefined;
  // Pin detection via sentinel + IntersectionObserver (same pattern as the PR changes view).
  // The pinned state still commits after the compositor has presented the crossing scroll
  // position, so nothing that must be right on that frame may depend on it: the list under
  // the docked search bar is occluded by the pin-state-free dock clip in the markup below.
  const headerPinned = useStickyHeaderPinned(stickySentinelRef, getListScrollViewport, !detailOpen);

  // Root band clip for the docked steady state. The dock clip lives inside the scroller and
  // moves with bottom rubber-band overscroll, which no scroll timeline can observe; this
  // clip on the ScrollArea root does not, so rows never rise into the header band. It
  // applies only once pinned: before that, the title scrolls through the top band.
  const { occlusionStyle: headerOcclusionStyle, bandHeight: headerHeight } =
    useScrollTopBandOcclusion(listScrollRoot, headerElement, headerPinned);

  // Keep the live search bar in-flow inside the ScrollArea while unpinned so macOS
  // rubber-band elastic overscroll moves it natively on the compositor (Chromium does not
  // propagate non-root elastic_overscroll to external ScrollTimeline or anchor-positioned
  // siblings). Once pinned, atomically move the same DOM host via moveBefore into the
  // anchor-positioned overlay slot outside the ScrollArea so it stays docked on bottom
  // rubber-band and escapes the root band clip, while preserving Input focus, IME, and
  // dropdown state. Both slots coincide whenever the host moves (anchor(top) tracks the
  // sticky slot on the compositor), so the handoff itself is never visible.
  useLayoutEffect(() => {
    if (detailOpen || !headerPortalHost) {
      headerPortalHost?.remove();
      return;
    }
    const targetSlot = headerPinned ? overlayHeaderSlotRef.current : inFlowHeaderSlotRef.current;
    if (targetSlot) {
      moveHeaderPortalHost(targetSlot, headerPortalHost);
    }
  }, [detailOpen, headerPinned, headerPortalHost]);

  useLayoutEffect(() => {
    return () => {
      headerPortalHost?.remove();
    };
  }, [headerPortalHost]);

  // The alpha-mask fade below the header band (onboarding-style) softens content
  // approaching the docked header, animating in on pin transitions.
  // Clear the mask immediately when unpinned so the in-flow header is never faded while
  // keeping --list-mask-top-alpha primed at 1 for the next pin fade-in.
  const listScrollRootStyle = useMemo<CSSProperties>(() => {
    if (!headerPinned) {
      return {
        "--list-mask-top-alpha": "1",
      } as CSSProperties;
    }
    return {
      ...headerOcclusionStyle,
      ...topScrollFadeMaskStyle(true, {
        bandHeightPx: headerHeight ?? 0,
      }),
    };
  }, [headerOcclusionStyle, headerHeight, headerPinned]);

  const filteredExtensions = catalog.filter((item) => {
    const query = searchText.trim().toLocaleLowerCase(i18n.language);
    if (!query) {
      return true;
    }

    return [
      item.displayName,
      item.description ?? "",
      item.author?.name ?? "",
      item.name,
      item.category ? t(`marketplace.categories.${item.category}`) : "",
      ...(item.keywords ?? []),
    ]
      .join(" ")
      .toLocaleLowerCase(i18n.language)
      .includes(query);
  });

  const listEmpty = filteredExtensions.length === 0;

  const isFiltering = searchText.trim().length > 0;
  // Featured rows lift out of the flat list into their own section; both
  // arrays stay display-name ordered because the host-sorted catalog is only
  // ever filtered here, never re-sorted.
  const featuredExtensions = filteredExtensions.filter((item) => item.featured);
  const restExtensions = filteredExtensions.filter((item) => !item.featured);
  const showFeaturedSection = !isFiltering && featuredExtensions.length > 0;
  // Category sections group the remaining rows; an "Other" section trails
  // them and exists only to follow real category sections — with no
  // categorized rows at all, the rest stays a flat list.
  const categorySections = groupMarketplaceEntriesByCategory(
    restExtensions,
    (category) => t(`marketplace.categories.${category}`),
    i18n.language,
  );
  const showCategorySections = !isFiltering && categorySections.length > 0;
  // The first section header gets the section-rhythm gap below the tab bar; a
  // flat list keeps the tab row's tighter pb-3-only gap.
  const hasSections = showFeaturedSection || showCategorySections;

  const openDetail = (extensionId: string) => {
    setDetailExtensionId(extensionId);
  };

  const closeDetail = () => {
    setDetailExtensionId(null);
  };

  const runInstallAction = useCallback(async (extensionId: string, action: () => Promise<void>) => {
    setInstallBusyIds((prev) => {
      const next = new Set(prev);
      next.add(extensionId);
      return next;
    });
    try {
      await action();
    } finally {
      setInstallBusyIds((prev) => {
        const next = new Set(prev);
        next.delete(extensionId);
        return next;
      });
    }
  }, []);

  const handleToggleEnabled = (item: DesktopMarketplaceCatalogEntry) => {
    void (async () => {
      try {
        await onSetExtensionEnabled({ id: item.id, enabled: !item.enabled });
      } catch {
        /* runtimeError */
      }
    })();
  };

  const installWithReviewGate = useCallback(
    async (item: DesktopMarketplaceCatalogEntry) => {
      const request = {
        name: item.name,
        marketplace: item.sourceName,
      };
      const result = await onInstallMarketplaceExtension(request);
      if (result.status === "review-required") {
        setReviewGate({
          extensionId: result.extensionId,
          displayName: item.displayName,
          reviewStatus: result.reviewStatus,
          retry: async () => {
            await onInstallMarketplaceExtension({ ...request, reviewAcknowledged: true });
          },
        });
        setReviewGateOpen(true);
      }
    },
    [onInstallMarketplaceExtension],
  );

  const handleInstall = (item: DesktopMarketplaceCatalogEntry) => {
    void runInstallAction(item.id, async () => {
      try {
        await installWithReviewGate(item);
      } catch {
        /* runtimeError */
      }
    });
  };

  const updateWithReviewGate = useCallback(
    async (item: DesktopMarketplaceCatalogEntry) => {
      const result = await onUpdateExtension({ id: item.id });
      if (result.status === "review-required") {
        setReviewGate({
          extensionId: result.extensionId,
          displayName: item.displayName,
          reviewStatus: result.reviewStatus,
          retry: async () => {
            await onUpdateExtension({ id: item.id, reviewAcknowledged: true });
          },
        });
        setReviewGateOpen(true);
      }
    },
    [onUpdateExtension],
  );

  const handleUpdate = (item: DesktopMarketplaceCatalogEntry) => {
    void runInstallAction(item.id, async () => {
      try {
        await updateWithReviewGate(item);
      } catch {
        /* runtimeError */
      }
    });
  };

  const handleAddFromDisk = () => {
    void (async () => {
      const directory = await onPickMarketplaceDirectory();
      if (!directory) {
        return;
      }
      try {
        const result = await onAddMarketplaceSource({ locator: directory });
        if (result.sourceId) {
          setActiveSourceId(result.sourceId);
        }
      } catch {
        /* runtimeError */
      }
    })();
  };

  const handleAddFromUrl = async (request: AddMarketplaceSourceRequest) => {
    const result = await onAddMarketplaceSource(request);
    if (result.sourceId) {
      setActiveSourceId(result.sourceId);
    }
  };

  const handleRemoveSource = (source: DesktopMarketplaceSource) => {
    setRemoveSourceTarget(source);
    setRemoveSourceDialogOpen(true);
  };

  const dismissRemoveSourceDialog = useCallback(() => {
    setRemoveSourceDialogOpen(false);
    runAfterRadixOverlayClose(() => {
      setRemoveSourceTarget(null);
    });
  }, []);

  // Keep the bound extension data mounted through the close animation;
  // clearing it at openChange(false) flashes an empty name on the last frame.
  const dismissReviewGate = useCallback(() => {
    setReviewGateOpen(false);
    runAfterRadixOverlayClose(() => {
      setReviewGate(null);
    });
  }, []);

  const dismissUninstallDialog = useCallback(() => {
    setUninstallDialogOpen(false);
    runAfterRadixOverlayClose(() => {
      setUninstallTarget(null);
    });
  }, []);

  const openUninstallDialog = useCallback((item: DesktopMarketplaceCatalogEntry) => {
    setUninstallTarget(item);
    setUninstallDialogOpen(true);
  }, []);

  const handleAuthorize =
    supportsExtensionActions && onInvokeExtensionAction
      ? (item: DesktopMarketplaceCatalogEntry, authorization: DesktopExtensionAuthorization) => {
          void runInstallAction(item.id, async () => {
            try {
              await onInvokeExtensionAction({
                id: item.id,
                actionId: authorization.action,
                params: { authorizationId: authorization.id },
              });
            } catch {
              /* runtimeError */
            }
          });
        }
      : undefined;

  const providerContributionsByExtensionId = useMemo(() => {
    const map = new Map<string, ProviderContributionSummaryDto[]>();
    for (const entry of providerCatalog ?? []) {
      const list = map.get(entry.extensionId);
      if (list) {
        list.push(entry);
      } else {
        map.set(entry.extensionId, [entry]);
      }
    }
    return map;
  }, [providerCatalog]);

  const providerAuthIdsForExtension = useCallback(
    (extensionId: string): ReadonlySet<string> | undefined => {
      const providers = providerContributionsByExtensionId.get(extensionId);
      if (!providers?.length) {
        return undefined;
      }
      const ids = new Set<string>();
      for (const provider of providers) {
        if (provider.authorization) {
          ids.add(provider.authorization);
        }
      }
      return ids.size > 0 ? ids : undefined;
    },
    [providerContributionsByExtensionId],
  );

  // One row renderer for every list context: featured-section rows and
  // flat-list rows are identical, only their grouping differs.
  const renderExtensionRow = (item: DesktopMarketplaceCatalogEntry) => (
    <div
      key={item.id}
      className={cn(
        // Ghost row: no card surface (border/background); hover only lays the
        // sidebar-style semi-transparent canvas wash (instant, no color fade).
        // Rows bleed 8px past the container's outer edge(s) into the page
        // padding, so the wash keeps a cushion around the content while the
        // content itself aligns with the container edges: leading icons flush
        // with the tab bar / section headers / search box on the left,
        // trailing action buttons flush with the header's Add button on the
        // right. In the two-column layout each row is its cell width plus one
        // outer bleed (sm), and sm:even moves the right column's bleed to the
        // right side — column widths stay equal and the inter-column gap
        // survives between washes.
        "flex -ml-2 w-[calc(100%+1rem)] items-center rounded-lg hover:bg-canvas-hover has-[[data-marketplace-row-primary]:focus-visible]:ring-2 has-[[data-marketplace-row-primary]:focus-visible]:ring-inset has-[[data-marketplace-row-primary]:focus-visible]:ring-ring/50 sm:w-[calc(100%+0.5rem)] sm:even:ml-0",
        item.installed && !item.enabled && "opacity-55",
      )}
    >
      <RovingFocusItem asChild tabStopId={item.id}>
        <button
          type="button"
          data-marketplace-row-primary=""
          onClick={() => openDetail(item.id)}
          // pl-2 is the wash's left cushion: on bleeding rows the icon lands
          // exactly on the container edge; on right-column rows it insets the
          // icon within the cell instead.
          className="flex min-w-0 flex-1 items-center gap-3 py-2.5 pl-2 pr-3 text-left outline-none"
        >
          <div className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-md border border-border/50 bg-muted text-muted-foreground">
            {item.iconUrl ? (
              <img src={item.iconUrl} alt="" className="size-full object-cover" aria-hidden />
            ) : (
              <Sparkles className="size-4" aria-hidden strokeWidth={1.75} />
            )}
          </div>
          <span className="min-w-0 flex-1">
            <span className="block truncate font-normal leading-snug text-foreground">
              {item.displayName}
            </span>
            {item.description ? (
              <span className="block truncate text-xs leading-snug text-muted-foreground">
                {item.description}
              </span>
            ) : null}
          </span>
        </button>
      </RovingFocusItem>
      <div className="flex shrink-0 items-center gap-1.5 pr-2">
        {item.installed ? (
          <>
            <MarketplaceInstalledExtensionActions
              item={item}
              rovingFocusId={item.id}
              authorizationVariant="secondary"
              disabled={installBusyIds.has(item.id)}
              onToggleEnabled={() => handleToggleEnabled(item)}
              onRequestUninstall={() => openUninstallDialog(item)}
              onAuthorize={handleAuthorize}
              providerInstanceAuthorizationIds={providerAuthIdsForExtension(item.id)}
            />
          </>
        ) : isInstallUnsupported(item) ? (
          <Tooltip delayDuration={300} disableHoverableContent>
            <TooltipTrigger asChild>
              <RovingFocusAction tabStopId={item.id}>
                <Button
                  type="button"
                  variant="secondary"
                  aria-disabled="true"
                  className="shrink-0 self-center opacity-50"
                >
                  {t("marketplace.install")}
                </Button>
              </RovingFocusAction>
            </TooltipTrigger>
            <TooltipContent>{t("marketplace.httpLocalSourceInstallUnsupported")}</TooltipContent>
          </Tooltip>
        ) : (
          <RovingFocusAction tabStopId={item.id}>
            <Button
              type="button"
              variant="secondary"
              disabled={installBusyIds.has(item.id)}
              className="shrink-0 self-center"
              onClick={() => handleInstall(item)}
            >
              {t("marketplace.install")}
            </Button>
          </RovingFocusAction>
        )}
      </div>
    </div>
  );

  return (
    <div
      data-spirit-surface="marketplace-shell"
      className="relative flex min-h-0 min-w-0 flex-1 flex-col text-sm"
    >
      <input
        ref={inputRef}
        type="file"
        accept=".zip,application/zip"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (!file) {
            return;
          }

          void (async () => {
            try {
              const archiveBase64 = await fileToBase64(file);
              await onImportExtension({
                archiveBase64,
                fileName: file.name,
              });
            } catch {
              /* runtimeError */
            }
          })();
        }}
      />

      {detailItem === undefined ? (
        <>
          <ScrollArea
            ref={setListScrollRoot}
            className="min-h-0 flex-1"
            type="hover"
            scrollHideDelay={450}
            style={listScrollRootStyle}
          >
            {/* Shares the conversation message list's max width and gutter; the docking search header below uses the same to stay aligned.
                overflow-y-clip keeps the shifted dock clip box from extending the scroll range. */}
            <div
              className={cn(
                "mx-auto w-full overflow-y-clip pb-8",
                CONVERSATION_GUTTER_X,
                CONVERSATION_MESSAGE_LIST_MAX_W,
              )}
            >
              {/* The top gap and title scroll away; the sticky anchor placeholder below
                  reserves the search bar's flow space and drives the overlay header's
                  compositor position via CSS Anchor Positioning. */}
              <div className="h-8" aria-hidden />
              <div className="space-y-1 pb-4">
                <h1 className={cn("flex items-center gap-2", DESKTOP_PAGE_TITLE_CLASS)}>
                  {t("marketplace.title")}
                  {snapshot?.extensionsLoading ? (
                    <LoaderCircle
                      className="size-4 animate-spin text-muted-foreground"
                      aria-label={t("common.loading")}
                      strokeWidth={1.75}
                    />
                  ) : null}
                </h1>
                <p className="text-sm text-muted-foreground">{t("marketplace.subtitle")}</p>
              </div>
              {/* Pin sentinel: when it scrolls above the viewport top, the search bar is
                  docked (see useStickyHeaderPinned). */}
              <div
                ref={stickySentinelRef}
                className="pointer-events-none h-px w-full -mb-px"
                aria-hidden
              />
              <div
                ref={inFlowHeaderSlotRef}
                className={cn(
                  "spirit-marketplace-header-anchor sticky top-0 z-20",
                  headerPinned && "pointer-events-none",
                )}
                style={{ minHeight: headerHeight ?? undefined }}
              />
              {/* Everything that scrolls beneath the docked search bar. The dock clip pins its
                  top edge under the header band on the compositor, in the same frame as the
                  scroll (see `@spiritagent/ui/rendering/dock-clip.css`). */}
              <div
                className="spirit-dock-clip"
                style={{ "--spirit-dock-clip-inset": `${headerHeight ?? 0}px` } as CSSProperties}
              >
                <div>
                  {/* Marketplace domain tabs: below the search box, scroll away with the title.
                      Keep the existing max-width track, but let focus rings paint beyond it
                      instead of clipping their leading edge. The row hides when empty. */}
                  {showAll ? (
                    <RovingFocusGroup
                      asChild
                      orientation="horizontal"
                      loop
                      defaultCurrentTabStopId={resolvedActiveSourceId}
                    >
                      <div
                        className="flex items-center gap-1 overflow-x-visible whitespace-nowrap pb-3 pt-6"
                        role="tablist"
                        aria-label={t("marketplace.tabsLabel")}
                      >
                        {/* The All tab is pinned first and is the page default; it is a
                          pseudo source, so it carries no per-source context menu. */}
                        <RovingFocusItem
                          asChild
                          tabStopId="all"
                          active={resolvedActiveSourceId === "all"}
                        >
                          <Toggle
                            size="sm"
                            pressed={resolvedActiveSourceId === "all"}
                            onPressedChange={() => setActiveSourceId("all")}
                            role="tab"
                            aria-selected={resolvedActiveSourceId === "all"}
                            aria-pressed={undefined}
                            aria-label={t("marketplace.tabAll")}
                          >
                            {t("marketplace.tabAll")}
                          </Toggle>
                        </RovingFocusItem>
                        {visibleSources.map((source) => (
                          <MarketplaceSourceTab
                            key={source.id}
                            source={source}
                            active={resolvedActiveSourceId === source.id}
                            onSelect={setActiveSourceId}
                            onRemove={handleRemoveSource}
                          />
                        ))}
                      </div>
                    </RovingFocusGroup>
                  ) : null}

                  {listEmpty ? null : isFiltering ? (
                    // Search flattens to a single list: no sections, and zero
                    // results still surface as the noMatches state below.
                    <RovingFocusGrid asChild>
                      <div className="grid w-full grid-cols-1 gap-2 sm:grid-cols-2">
                        {filteredExtensions.map(renderExtensionRow)}
                      </div>
                    </RovingFocusGrid>
                  ) : (
                    <>
                      {hasSections ? (
                        // The tab row's pb-3 plus this h-3 lands the first section
                        // header one section-rhythm gap (24px) below the tab bar,
                        // matching the breathing room between sections.
                        <div className="h-3" aria-hidden />
                      ) : null}
                      {showFeaturedSection ? (
                        // mb-6 steps above the page's mb-4 flow-gap rhythm: sections
                        // read as separate blocks with breathing room between them.
                        <MarketplaceCatalogSection
                          ariaLabel={t("marketplace.featured")}
                          title={t("marketplace.featured")}
                          items={featuredExtensions}
                          className="mb-6"
                          renderRow={renderExtensionRow}
                        />
                      ) : null}
                      {showCategorySections ? (
                        categorySections.map((section) => {
                          const sectionTitle = section.category
                            ? t(`marketplace.categories.${section.category}`)
                            : t("marketplace.categories.other");
                          return (
                            <MarketplaceCatalogSection
                              key={section.category ?? "other"}
                              ariaLabel={sectionTitle}
                              title={sectionTitle}
                              items={section.items}
                              className="mb-6 last:mb-0"
                              renderRow={renderExtensionRow}
                            />
                          );
                        })
                      ) : restExtensions.length > 0 ? (
                        // No category sections at all: the flat list is not
                        // truncated — with nothing sectioned below it, a long list
                        // hides nothing.
                        <div className="grid w-full grid-cols-1 gap-2 sm:grid-cols-2">
                          {restExtensions.map(renderExtensionRow)}
                        </div>
                      ) : null}
                    </>
                  )}
                </div>
              </div>
              {/* Empty states stay outside the dock clip, whose content wrapper is a containing
                  block: they center against the whole marketplace viewport. */}
              {!listEmpty ? null : catalog.length === 0 ? (
                <EmptyCard
                  className="absolute inset-0 flex flex-col items-center justify-center"
                  icon={<Blocks strokeWidth={1.75} />}
                  title={t("marketplace.empty")}
                  description={t("marketplace.emptyDescription")}
                />
              ) : (
                <EmptyCard
                  className="absolute inset-0 flex flex-col items-center justify-center"
                  icon={<Search strokeWidth={1.75} />}
                  title={t("marketplace.noMatchesTitle", { query: searchText.trim() })}
                  description={t("marketplace.noMatchesDescription")}
                />
              )}
            </div>
          </ScrollArea>
          <div
            ref={overlayHeaderSlotRef}
            className={cn(
              "spirit-marketplace-header-overlay absolute z-20",
              !headerPinned && "pointer-events-none",
            )}
          />
          {headerPortalHost
            ? createPortal(
                <div
                  ref={setHeaderElement}
                  className={cn(
                    "w-full",
                    headerPinned && !useTranslucency ? "bg-background" : "bg-transparent",
                  )}
                >
                  <div className="flex items-center gap-2">
                    <div
                      className={cn(
                        "relative min-w-0 flex-1",
                        DESKTOP_OVERLAY_LIST_FILTER_INPUT_SHELL,
                        "rounded-full",
                      )}
                    >
                      <Search
                        className="pointer-events-none absolute left-3 top-1/2 z-10 size-3.5 -translate-y-1/2 text-muted-foreground"
                        aria-hidden
                        strokeWidth={1.75}
                      />
                      <Input
                        ref={searchInputRef}
                        value={searchText}
                        onChange={(event) => setSearchText(event.target.value)}
                        placeholder={t("marketplace.searchPlaceholder")}
                        className={cn(DESKTOP_FORM_INPUT_INNER, "pl-9 pr-3.5")}
                      />
                    </div>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          type="button"
                          size="sm"
                          shape="pill"
                          className="h-8 shrink-0 px-3.5"
                          disabled={extensionsInstalling}
                        >
                          {extensionsInstalling ? (
                            <LoaderCircle
                              className="size-4 animate-spin"
                              aria-hidden
                              strokeWidth={1.75}
                            />
                          ) : null}
                          {t("common.add")}
                          <ChevronDown
                            className="size-3.5 shrink-0"
                            aria-hidden
                            strokeWidth={1.75}
                          />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="min-w-44 p-1">
                        {onGenerateExtensionNavigate ? (
                          <DropdownMenuItem
                            className="gap-2"
                            onSelect={() => onGenerateExtensionNavigate()}
                          >
                            <Sparkles
                              className="size-3.5 shrink-0"
                              aria-hidden
                              strokeWidth={1.75}
                            />
                            {t("marketplace.generateExtension")}
                          </DropdownMenuItem>
                        ) : null}
                        <DropdownMenuItem
                          className="gap-2"
                          onSelect={() => inputRef.current?.click()}
                        >
                          <Blocks className="size-3.5 shrink-0" aria-hidden strokeWidth={1.75} />
                          {t("marketplace.importExtension")}
                        </DropdownMenuItem>
                        <DropdownMenuSub>
                          <DropdownMenuSubTrigger className="gap-2">
                            <Store className="size-3.5 shrink-0" aria-hidden strokeWidth={1.75} />
                            {t("marketplace.addMarketplace")}
                          </DropdownMenuSubTrigger>
                          <DropdownMenuSubContent className="min-w-44 p-1">
                            <DropdownMenuItem className="gap-2" onSelect={handleAddFromDisk}>
                              <Folder
                                className="size-3.5 shrink-0"
                                aria-hidden
                                strokeWidth={1.75}
                              />
                              {t("marketplace.addFromDisk")}
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              className="gap-2"
                              onSelect={() => setAddSourceOpen(true)}
                            >
                              <Globe className="size-3.5 shrink-0" aria-hidden strokeWidth={1.75} />
                              {t("marketplace.addFromUrl")}
                            </DropdownMenuItem>
                          </DropdownMenuSubContent>
                        </DropdownMenuSub>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </div>,
                headerPortalHost,
              )
            : null}
        </>
      ) : (
        <MarketplaceDetailView
          item={detailItem}
          providerContributions={providerContributionsByExtensionId.get(detailItem.id)}
          onBack={closeDetail}
          itemActionBusy={installBusyIds.has(detailItem.id)}
          installUnsupported={isInstallUnsupported(detailItem)}
          onInstall={() => handleInstall(detailItem)}
          onUpdate={() => handleUpdate(detailItem)}
          onToggleEnabled={() => handleToggleEnabled(detailItem)}
          onRequestUninstall={() => openUninstallDialog(detailItem)}
          onAuthorize={handleAuthorize}
          useTranslucency={useTranslucency}
        />
      )}

      <MarketplaceAddSourceDialog
        open={addSourceOpen}
        onOpenChange={setAddSourceOpen}
        busy={extensionsBusy}
        onSubmit={handleAddFromUrl}
      />

      <AlertDialog
        open={reviewGateOpen}
        onOpenChange={(open) => {
          if (!open) {
            dismissReviewGate();
          }
        }}
        title={t("marketplace.reviewRequiredTitle", { name: reviewGate?.displayName ?? "" })}
        description={t(
          reviewGate?.reviewStatus === "revoked"
            ? "marketplace.reviewRequiredRevoked"
            : "marketplace.reviewRequiredUnverified",
          { name: reviewGate?.displayName ?? "" },
        )}
        confirmLabel={t("marketplace.reviewRequiredContinue")}
        cancelLabel={t("common.cancel")}
        variant="default"
        busy={extensionsBusy}
        onConfirm={async () => {
          const target = reviewGate;
          if (!target) {
            return;
          }
          await runInstallAction(target.extensionId, async () => {
            try {
              await target.retry(true);
              dismissReviewGate();
            } catch {
              /* runtimeError */
            }
          });
        }}
      />

      <AlertDialog
        open={removeSourceDialogOpen}
        onOpenChange={(open) => {
          if (open) {
            setRemoveSourceDialogOpen(true);
          } else if (!extensionsBusy) {
            dismissRemoveSourceDialog();
          }
        }}
        title={t("marketplace.removeMarketplaceConfirmTitle", {
          name: removeSourceTarget?.displayName ?? "",
        })}
        description={t("marketplace.removeMarketplaceConfirmDescription")}
        confirmLabel={t("marketplace.removeMarketplace")}
        cancelLabel={t("common.cancel")}
        busy={extensionsBusy}
        onConfirm={async () => {
          const target = removeSourceTarget;
          if (!target) {
            return;
          }
          try {
            await onRemoveMarketplaceSource({ name: target.name });
            if (resolvedActiveSourceId === target.id) {
              setActiveSourceId("built-in");
            }
            dismissRemoveSourceDialog();
          } catch {
            /* runtimeError */
          }
        }}
      />

      <AlertDialog
        open={uninstallDialogOpen}
        onOpenChange={(open) => {
          if (!open) {
            dismissUninstallDialog();
          }
        }}
        title={t(
          uninstallTarget?.sourceId === "built-in"
            ? "marketplace.uninstallBuiltInConfirmTitle"
            : uninstallTarget?.sourceId === "personal"
              ? "marketplace.uninstallPersonalConfirmTitle"
              : "marketplace.uninstallExtensionConfirmTitle",
          { name: uninstallTarget?.displayName ?? "" },
        )}
        description={t(
          uninstallTarget?.sourceId === "built-in"
            ? "marketplace.uninstallBuiltInConfirmDescription"
            : uninstallTarget?.sourceId === "personal"
              ? "marketplace.uninstallPersonalConfirmDescription"
              : "marketplace.uninstallExtensionConfirmDescription",
        )}
        confirmLabel={t("marketplace.uninstall")}
        cancelLabel={t("common.cancel")}
        busy={extensionsBusy}
        onConfirm={async () => {
          const target = uninstallTarget;
          if (!target) {
            return;
          }
          try {
            await onDeleteExtension({ id: target.id });
            dismissUninstallDialog();
          } catch {
            /* runtimeError */
          }
        }}
      />
    </div>
  );
}
