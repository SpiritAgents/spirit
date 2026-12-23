import { Folder } from "@spiritagent/icons/folder";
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

import { Blocks, Sparkles, Store } from "lucide-react";

import { MarketplaceAddSourceDialog } from "@/components/marketplace-add-source-dialog";
import { MarketplaceCatalogSection } from "@/components/marketplace-catalog-section";
import { MarketplaceDetailView } from "@/components/marketplace-detail-view";
import { MarketplaceInstalledExtensionActions } from "@/components/marketplace-installed-extension-actions";
import { MarketplaceSourceTab } from "@/components/marketplace-source-tab";
import { AlertDialog } from "@spiritagent/ui/alert-dialog";
import { Button } from "@spiritagent/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@spiritagent/ui/dropdown-menu";
import { EmptyCard } from "@spiritagent/ui/empty";
import { Input } from "@spiritagent/ui/input";
import { ScrollArea } from "@spiritagent/ui/scroll-area";
import { Toggle } from "@spiritagent/ui/toggle";
import { Tooltip, TooltipContent, TooltipTrigger } from "@spiritagent/ui/tooltip";
import {
  RovingFocusAction,
  RovingFocusGrid,
  RovingFocusGroup,
  RovingFocusItem,
} from "@spiritagent/ui/roving-focus-group";
import {
  scrollAreaViewport,
  useStickyHeaderPinned,
} from "@spiritagent/ui/rendering/use-sticky-header-pinned";
import {
  DESKTOP_FORM_INPUT_INNER,
  DESKTOP_OVERLAY_LIST_FILTER_INPUT_SHELL,
  DESKTOP_OVERLAY_SHORT_LIST_PADDING,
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
import { atomicMoveNode } from "@/lib/mcp-apps/pane-state";
import { runAfterOverlayClose } from "@spiritagent/ui/overlay-motion";
import { useScrollTopBandOcclusion } from "@spiritagent/ui/rendering/scroll-top-band-occlusion";
import { cn } from "@spiritagent/ui/cn";
import type {
  AddMarketplaceSourceRequest,
  DeleteExtensionRequest,
  DesktopMarketplaceCatalogEntry,
  DesktopMarketplaceInstallResult,
  DesktopExtensionAuthorization,
  InvokeExtensionActionRequest,
  DesktopMarketplaceSource,
  DesktopMarketplaceUpdateResult,
  ImportExtensionRequest,
  ProviderContributionSummaryDto,
  RemoveMarketplaceSourceRequest,
  SetExtensionEnabledRequest,
  UpdateExtensionRequest,
} from "@spiritagent/api/types";

const EMPTY_SOURCES: DesktopMarketplaceSource[] = [];
const EMPTY_CATALOGS: Record<string, DesktopMarketplaceCatalogEntry[]> = {};
const EMPTY_CATALOG: DesktopMarketplaceCatalogEntry[] = [];
const EMPTY_CATEGORY_SECTIONS: ReturnType<typeof groupMarketplaceEntriesByCategory> = [];

type MarketplaceViewProps = {
  /** Controlled extension detail ID owned by app navigation history; falls back to local state when omitted. */
  detailExtensionId?: string | null;
  onOpenExtensionDetail?: (extensionId: string) => void;
  onCloseExtensionDetail?: () => void;
  snapshot: {
    marketplaceSources?: DesktopMarketplaceSource[];
    marketplaceCatalogs?: Record<string, DesktopMarketplaceCatalogEntry[]>;
    marketplaceCatalogAll?: DesktopMarketplaceCatalogEntry[];
    marketplaceWarnings?: string[];
    extensionsLoading?: boolean;
  } | null;
  providerCatalog?: readonly ProviderContributionSummaryDto[];
  extensionsBusy: boolean;
  onImportExtension: (request: ImportExtensionRequest) => Promise<void>;
  onInstallMarketplaceExtension: (request: {
    name: string;
    marketplace?: string;
  }) => Promise<DesktopMarketplaceInstallResult>;
  onUpdateExtension: (request: UpdateExtensionRequest) => Promise<DesktopMarketplaceUpdateResult>;
  onAddMarketplaceSource: (request: AddMarketplaceSourceRequest) => Promise<{ sourceId: string }>;
  onRemoveMarketplaceSource: (request: RemoveMarketplaceSourceRequest) => Promise<void>;
  onPickMarketplaceDirectory?: () => Promise<string | null>;
  onDeleteExtension: (request: DeleteExtensionRequest) => Promise<void>;
  onSetExtensionEnabled: (request: SetExtensionEnabledRequest) => Promise<void>;
  onInvokeExtensionAction?: (request: InvokeExtensionActionRequest) => Promise<unknown>;
  supportsExtensionActions?: boolean;
  onGenerateExtensionNavigate?: () => void;
  extensionsInstalling?: boolean;
  useTranslucency?: boolean;
};

export function MarketplaceView({
  detailExtensionId: controlledDetailExtensionId,
  onOpenExtensionDetail,
  onCloseExtensionDetail,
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
  const uninstallDialogOpenRef = useRef(false);
  const [uncontrolledDetailExtensionId, setUncontrolledDetailExtensionId] = useState<string | null>(
    null,
  );
  const detailExtensionIdControlled = controlledDetailExtensionId !== undefined;
  const detailExtensionId = detailExtensionIdControlled
    ? controlledDetailExtensionId
    : uncontrolledDetailExtensionId;
  const [addSourceOpen, setAddSourceOpen] = useState(false);
  const [removeSourceTarget, setRemoveSourceTarget] = useState<DesktopMarketplaceSource | null>(
    null,
  );
  const [removeSourceDialogOpen, setRemoveSourceDialogOpen] = useState(false);
  const removeSourceDialogOpenRef = useRef(false);
  /** Active per-extension action refcounts; other rows stay clickable. */
  const [installBusyCounts, setInstallBusyCounts] = useState<ReadonlyMap<string, number>>(
    () => new Map(),
  );
  const isItemActionBusy = (extensionId: string) => (installBusyCounts.get(extensionId) ?? 0) > 0;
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
  const sources = snapshot?.marketplaceSources ?? EMPTY_SOURCES;
  const catalogs = snapshot?.marketplaceCatalogs ?? EMPTY_CATALOGS;
  // Internal-source tabs hide while their catalog is empty; the All tab shows
  // exactly when any tab shows, so an all-empty marketplace hides the tab bar.
  const visibleSources = useMemo(
    () => filterVisibleMarketplaceSources(sources, catalogs),
    [catalogs, sources],
  );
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
      ? (snapshot?.marketplaceCatalogAll ?? EMPTY_CATALOG)
      : (catalogs[resolvedActiveSourceId] ?? EMPTY_CATALOG);
  // HTTP registries cannot serve directory content, so local-path artifacts are
  // listed but not installable there; the CLI surfaces the same rule as an
  // install-time error.
  const httpIndexSourceIds = useMemo(() => {
    const ids = new Set<string>();
    for (const source of sources) {
      if (source.kind === "http-index") {
        ids.add(source.id);
      }
    }
    return ids;
  }, [sources]);
  const isInstallUnsupported = (item: DesktopMarketplaceCatalogEntry) =>
    item.artifactKind === "local" && httpIndexSourceIds.has(item.sourceId);
  const detailItem = useMemo(() => {
    if (!detailExtensionId) {
      return undefined;
    }
    const direct = catalog.find((item) => item.id === detailExtensionId);
    if (direct) {
      return direct;
    }
    for (const entries of Object.values(catalogs)) {
      const match = entries.find((item) => item.id === detailExtensionId);
      if (match) {
        return match;
      }
    }
    return undefined;
  }, [catalog, catalogs, detailExtensionId]);
  // A reveal can name an extension no catalog lists (or lists yet); the list stays up until
  // it appears.
  const detailOpen = detailItem !== undefined;
  // IntersectionObserver can fire one frame after the search bar docks.
  // Keep the list clipped independently of the pinned state.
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
      atomicMoveNode(targetSlot, headerPortalHost);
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

  const indexedCatalog = useMemo(() => {
    const locale = i18n.language;
    const categoryLabelCache = new Map<string, string>();
    return catalog.map((item) => {
      let categoryLabel = "";
      if (item.category) {
        const cached = categoryLabelCache.get(item.category);
        if (cached !== undefined) {
          categoryLabel = cached;
        } else {
          categoryLabel = t(`marketplace.categories.${item.category}`);
          categoryLabelCache.set(item.category, categoryLabel);
        }
      }
      return {
        item,
        haystack: [
          item.displayName,
          item.description ?? "",
          item.author?.name ?? "",
          item.name,
          categoryLabel,
          ...(item.keywords ?? []),
        ]
          .join(" ")
          .toLocaleLowerCase(locale),
      };
    });
  }, [catalog, i18n.language, t]);

  const trimmedSearch = searchText.trim();
  const normalizedQuery = useMemo(
    () => trimmedSearch.toLocaleLowerCase(i18n.language),
    [i18n.language, trimmedSearch],
  );

  const filteredExtensions = useMemo(() => {
    if (!normalizedQuery) {
      return catalog;
    }
    const matches: DesktopMarketplaceCatalogEntry[] = [];
    for (let index = 0; index < indexedCatalog.length; index += 1) {
      const entry = indexedCatalog[index]!;
      if (entry.haystack.includes(normalizedQuery)) {
        matches.push(entry.item);
      }
    }
    return matches;
  }, [catalog, indexedCatalog, normalizedQuery]);

  const listEmpty = filteredExtensions.length === 0;

  const isFiltering = trimmedSearch.length > 0;
  const { featuredExtensions, restExtensions } = useMemo(() => {
    if (isFiltering) {
      return { featuredExtensions: EMPTY_CATALOG, restExtensions: EMPTY_CATALOG };
    }
    const featured: DesktopMarketplaceCatalogEntry[] = [];
    const rest: DesktopMarketplaceCatalogEntry[] = [];
    for (let index = 0; index < filteredExtensions.length; index += 1) {
      const item = filteredExtensions[index]!;
      if (item.featured) {
        featured.push(item);
      } else {
        rest.push(item);
      }
    }
    return { featuredExtensions: featured, restExtensions: rest };
  }, [filteredExtensions, isFiltering]);

  const showFeaturedSection = !isFiltering && featuredExtensions.length > 0;
  const categorySections = useMemo(
    () =>
      isFiltering
        ? EMPTY_CATEGORY_SECTIONS
        : groupMarketplaceEntriesByCategory(
            restExtensions,
            (category) => t(`marketplace.categories.${category}`),
            i18n.language,
          ),
    [i18n.language, isFiltering, restExtensions, t],
  );
  const showCategorySections = !isFiltering && categorySections.length > 0;
  const hasSections = showFeaturedSection || showCategorySections;

  const openDetail = (extensionId: string) => {
    if (onOpenExtensionDetail) {
      onOpenExtensionDetail(extensionId);
      return;
    }
    setUncontrolledDetailExtensionId(extensionId);
  };

  const closeDetail = () => {
    if (onCloseExtensionDetail) {
      onCloseExtensionDetail();
      return;
    }
    setUncontrolledDetailExtensionId(null);
  };

  const runInstallAction = useCallback(async (extensionId: string, action: () => Promise<void>) => {
    setInstallBusyCounts((prev) => {
      const next = new Map(prev);
      next.set(extensionId, (next.get(extensionId) ?? 0) + 1);
      return next;
    });
    try {
      await action();
    } finally {
      setInstallBusyCounts((prev) => {
        const current = prev.get(extensionId) ?? 0;
        if (current <= 0) {
          return prev;
        }
        const next = new Map(prev);
        if (current <= 1) {
          next.delete(extensionId);
        } else {
          next.set(extensionId, current - 1);
        }
        return next;
      });
    }
  }, []);

  const handleToggleEnabled = (item: DesktopMarketplaceCatalogEntry) => {
    void runInstallAction(item.id, async () => {
      try {
        await onSetExtensionEnabled({ id: item.id, enabled: !item.enabled });
      } catch {
        /* runtimeError */
      }
    });
  };

  const handleInstall = (item: DesktopMarketplaceCatalogEntry) => {
    void runInstallAction(item.id, async () => {
      try {
        await onInstallMarketplaceExtension({
          name: item.name,
          marketplace: item.sourceName,
        });
      } catch {
        /* runtimeError */
      }
    });
  };

  const handleUpdate = (item: DesktopMarketplaceCatalogEntry) => {
    void runInstallAction(item.id, async () => {
      try {
        await onUpdateExtension({ id: item.id });
      } catch {
        /* runtimeError */
      }
    });
  };

  const handleAddFromDisk = () => {
    if (!onPickMarketplaceDirectory) {
      return;
    }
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
    removeSourceDialogOpenRef.current = true;
    setRemoveSourceTarget(source);
    setRemoveSourceDialogOpen(true);
  };

  const dismissRemoveSourceDialog = useCallback(() => {
    removeSourceDialogOpenRef.current = false;
    setRemoveSourceDialogOpen(false);
    runAfterOverlayClose(() => {
      if (!removeSourceDialogOpenRef.current) {
        setRemoveSourceTarget(null);
      }
    });
  }, []);

  // Keep the bound extension data mounted through the close animation;
  // clearing it at openChange(false) flashes an empty name on the last frame.
  const dismissUninstallDialog = useCallback(() => {
    uninstallDialogOpenRef.current = false;
    setUninstallDialogOpen(false);
    runAfterOverlayClose(() => {
      if (!uninstallDialogOpenRef.current) {
        setUninstallTarget(null);
      }
    });
  }, []);

  const openUninstallDialog = useCallback((item: DesktopMarketplaceCatalogEntry) => {
    uninstallDialogOpenRef.current = true;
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

  const renderExtensionRow = (item: DesktopMarketplaceCatalogEntry) => (
    <div
      key={item.id}
      className={cn(
        "flex -ms-2 w-[calc(100%+1rem)] items-center rounded-lg hover:bg-canvas-hover has-[[data-marketplace-row-primary]:focus-visible]:ring-2 has-[[data-marketplace-row-primary]:focus-visible]:ring-inset has-[[data-marketplace-row-primary]:focus-visible]:ring-ring/50 sm:w-[calc(100%+0.5rem)] sm:even:ms-0",
        item.installed && !item.enabled && "opacity-55",
      )}
    >
      <RovingFocusItem asChild tabStopId={item.id}>
        <button
          type="button"
          data-marketplace-row-primary=""
          onClick={() => openDetail(item.id)}
          className="flex min-w-0 flex-1 items-center gap-3 py-2.5 ps-2 pe-3 text-start outline-none"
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
      <div className="flex shrink-0 items-center gap-1.5 pe-2">
        {item.installed ? (
          <>
            <MarketplaceInstalledExtensionActions
              item={item}
              rovingFocusId={item.id}
              authorizationVariant="secondary"
              disabled={isItemActionBusy(item.id)}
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
              disabled={isItemActionBusy(item.id)}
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
            overscroll="contain"
            className="min-h-0 flex-1"
            type="hover"
            scrollHideDelay={450}
            style={listScrollRootStyle}
          >
            <div
              className={cn(
                "mx-auto w-full overflow-y-clip pb-8",
                CONVERSATION_GUTTER_X,
                CONVERSATION_MESSAGE_LIST_MAX_W,
              )}
            >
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
              <div
                className="spirit-dock-clip"
                style={{ "--spirit-dock-clip-inset": `${headerHeight ?? 0}px` } as CSSProperties}
              >
                <div>
                  {showAll ? (
                    <RovingFocusGroup
                      asChild
                      orientation="horizontal"
                      loop
                      defaultCurrentTabStopId={resolvedActiveSourceId}
                    >
                      <div
                        className="-mx-1 flex items-center gap-1 overflow-x-auto overscroll-x-contain whitespace-nowrap px-1 pb-3 pt-6"
                        role="tablist"
                        aria-label={t("marketplace.tabsLabel")}
                      >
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
                    <RovingFocusGrid asChild>
                      <div className="grid w-full grid-cols-1 gap-2 sm:grid-cols-2">
                        {filteredExtensions.map(renderExtensionRow)}
                      </div>
                    </RovingFocusGrid>
                  ) : (
                    <>
                      {hasSections ? <div className="h-3" aria-hidden /> : null}
                      {showFeaturedSection ? (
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
                        <RovingFocusGrid asChild>
                          <div className="grid w-full grid-cols-1 gap-2 sm:grid-cols-2">
                            {restExtensions.map(renderExtensionRow)}
                          </div>
                        </RovingFocusGrid>
                      ) : null}
                    </>
                  )}
                </div>
              </div>
              {/* Empty states stay outside the dock clip, whose content wrapper is a containing
                  block: they center against the whole marketplace viewport. */}
              {!listEmpty ? null : catalog.length === 0 ? (
                <EmptyCard
                  className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center"
                  icon={<Blocks strokeWidth={1.75} />}
                  title={t("marketplace.empty")}
                  description={t("marketplace.emptyDescription")}
                />
              ) : (
                <EmptyCard
                  className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center"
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
                        className="pointer-events-none absolute start-3 top-1/2 z-10 size-3.5 -translate-y-1/2 text-muted-foreground"
                        aria-hidden
                        strokeWidth={1.75}
                      />
                      <Input
                        ref={searchInputRef}
                        value={searchText}
                        onChange={(event) => setSearchText(event.target.value)}
                        aria-label={t("marketplace.searchPlaceholder")}
                        placeholder={t("marketplace.searchPlaceholder")}
                        className={cn(DESKTOP_FORM_INPUT_INNER, "ps-9 pe-3.5")}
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
                      <DropdownMenuContent
                        align="end"
                        className={cn("min-w-44", DESKTOP_OVERLAY_SHORT_LIST_PADDING)}
                      >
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
                        {onPickMarketplaceDirectory ? (
                          <DropdownMenuSub>
                            <DropdownMenuSubTrigger className="gap-2">
                              <Store className="size-3.5 shrink-0" aria-hidden strokeWidth={1.75} />
                              {t("marketplace.addMarketplace")}
                            </DropdownMenuSubTrigger>
                            <DropdownMenuSubContent
                              className={cn("min-w-44", DESKTOP_OVERLAY_SHORT_LIST_PADDING)}
                            >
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
                                <Globe
                                  className="size-3.5 shrink-0"
                                  aria-hidden
                                  strokeWidth={1.75}
                                />
                                {t("marketplace.addFromUrl")}
                              </DropdownMenuItem>
                            </DropdownMenuSubContent>
                          </DropdownMenuSub>
                        ) : (
                          <DropdownMenuItem
                            className="gap-2"
                            onSelect={() => setAddSourceOpen(true)}
                          >
                            <Store className="size-3.5 shrink-0" aria-hidden strokeWidth={1.75} />
                            {t("marketplace.addMarketplace")}
                          </DropdownMenuItem>
                        )}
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
          itemActionBusy={isItemActionBusy(detailItem.id)}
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
        open={removeSourceDialogOpen}
        onOpenChange={(open) => {
          if (open) {
            removeSourceDialogOpenRef.current = true;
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
              setActiveSourceId("all");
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
          if (open) {
            uninstallDialogOpenRef.current = true;
            setUninstallDialogOpen(true);
          } else {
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
