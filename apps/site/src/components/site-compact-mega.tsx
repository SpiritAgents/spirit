"use client";

import {
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";

import { protectBrandTokens } from "@/components/no-translate";
import { getFocusableElements, getNextTrappedFocusTarget } from "@/lib/focus-management";
import {
  DOCS_MOBILE_MEGA_CLOSE_EVENT,
  DOCS_MOBILE_MEGA_OPEN_EVENT,
  SITE_MEGA_PANEL_DURATION_MS,
  SITE_MEGA_PANEL_HEIGHT_TRANSITION,
  SITE_NAV_COMPACT_COLLAPSE_QUERY,
} from "@/lib/site-layout";
import { isInternalNextRouteHref } from "@/lib/site-link";
import { SITE_NAV_MENU_KEYS, type SiteNavMenu, type SiteNavMenuKey } from "@/lib/site-nav-menus";
import { FONT_WEIGHT_NORMAL } from "@/lib/typography";
import { cn } from "@spiritagent/ui/cn";

type CompactPanelKey = "root" | SiteNavMenuKey;

const COMPACT_PANEL_KEYS: CompactPanelKey[] = ["root", ...SITE_NAV_MENU_KEYS];
const ROOT_PANEL_KEYS: CompactPanelKey[] = ["root"];

export const COMPACT_MEGA_ITEM_CLASS = cn(
  `block w-fit cursor-pointer rounded-sm text-[28px] ${FONT_WEIGHT_NORMAL} leading-[1.2] tracking-[-0.01em] text-foreground`,
  "transition-colors duration-150 hover:text-foreground/60",
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
);

/**
 * Narrow-viewport mega menu: Explore (Features / Resources) plus optional extra
 * root content (docs tree). Nested panels cross-fade while height interpolates,
 * matching the desktop nav mega. The height box stays mounted at height 0 when
 * closed so the next open can animate from 0 instead of jumping to full height.
 */
export function SiteCompactMega({
  open,
  onClose,
  menus = [],
  exploreLabel,
  backLabel,
  frameClass,
  rootExtra,
  collapseQuery = SITE_NAV_COMPACT_COLLAPSE_QUERY,
}: {
  open: boolean;
  onClose: () => void;
  menus?: SiteNavMenu[];
  exploreLabel: string;
  backLabel: string;
  frameClass: string;
  rootExtra?: ReactNode;
  collapseQuery?: string;
}) {
  const [panel, setPanel] = useState<CompactPanelKey>("root");
  const [visiblePanel, setVisiblePanel] = useState<CompactPanelKey>("root");
  const [panelHeights, setPanelHeights] = useState<Record<CompactPanelKey, number>>({
    root: 0,
    features: 0,
    resources: 0,
  });
  const panelRefs = useRef<Record<CompactPanelKey, HTMLDivElement | null>>({
    root: null,
    features: null,
    resources: null,
  });
  const previouslyFocusedRef = useRef<HTMLElement | null>(null);
  const lastDrilldownKeyRef = useRef<SiteNavMenuKey | null>(null);
  const previousActivePanelRef = useRef<CompactPanelKey>("root");
  const skipFocusRestoreRef = useRef(false);
  const wasOpenRef = useRef(false);
  const overlayTarget = useSyncExternalStore(
    () => () => {},
    () => document.body,
    () => null,
  );
  const hasExplore = menus.length > 0;
  const panelKeys = useMemo(
    () => (hasExplore ? COMPACT_PANEL_KEYS : ROOT_PANEL_KEYS),
    [hasExplore],
  );
  const activePanel: CompactPanelKey =
    panel !== "root" && !menus.some((menu) => menu.key === panel) ? "root" : panel;
  const visibleKey: CompactPanelKey =
    visiblePanel !== "root" && !menus.some((menu) => menu.key === visiblePanel)
      ? "root"
      : visiblePanel;

  const [previousOpen, setPreviousOpen] = useState(open);
  if (previousOpen !== open) {
    setPreviousOpen(open);
    if (open) {
      setPanel("root");
      setVisiblePanel("root");
    }
  }

  useEffect(() => {
    if (open) {
      return;
    }
    const timer = window.setTimeout(() => {
      setPanel("root");
      setVisiblePanel("root");
    }, SITE_MEGA_PANEL_DURATION_MS);
    return () => window.clearTimeout(timer);
  }, [open]);
  if (open && visiblePanel !== panel) {
    setVisiblePanel(panel);
  }

  useEffect(() => {
    const observer = new ResizeObserver(() => {
      setPanelHeights((current) => {
        let changed = false;
        const next = { ...current };
        for (const key of panelKeys) {
          const el = panelRefs.current[key];
          if (!el) continue;
          const height = el.offsetHeight;
          if (next[key] !== height) {
            next[key] = height;
            changed = true;
          }
        }
        return changed ? next : current;
      });
    });
    for (const key of panelKeys) {
      const el = panelRefs.current[key];
      if (el) observer.observe(el);
    }
    return () => observer.disconnect();
  }, [panelKeys]);

  useEffect(() => {
    if (!open) return;
    window.dispatchEvent(new Event(DOCS_MOBILE_MEGA_OPEN_EVENT));
    return () => {
      window.dispatchEvent(new Event(DOCS_MOBILE_MEGA_CLOSE_EVENT));
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [open]);

  useEffect(() => {
    if (open) {
      if (!wasOpenRef.current) {
        previouslyFocusedRef.current =
          document.activeElement instanceof HTMLElement ? document.activeElement : null;
        skipFocusRestoreRef.current = false;
        wasOpenRef.current = true;
      }
      return;
    }

    if (wasOpenRef.current) {
      wasOpenRef.current = false;
      const shouldRestore = !skipFocusRestoreRef.current;
      skipFocusRestoreRef.current = false;
      lastDrilldownKeyRef.current = null;
      if (shouldRestore) {
        const trigger =
          previouslyFocusedRef.current?.isConnected === true
            ? previouslyFocusedRef.current
            : document.querySelector<HTMLElement>('button[aria-controls="site-compact-mega"]');
        trigger?.focus();
      }
      previouslyFocusedRef.current = null;
    }
  }, [open]);

  useEffect(() => {
    if (!open) {
      previousActivePanelRef.current = "root";
      return;
    }

    const fromPanel = previousActivePanelRef.current;

    const frameId = window.requestAnimationFrame(() => {
      previousActivePanelRef.current = activePanel;
      const activeEl = panelRefs.current[activePanel];
      if (!activeEl) return;

      if (activePanel === "root" && fromPanel !== "root" && lastDrilldownKeyRef.current) {
        const trigger = activeEl.querySelector<HTMLElement>(
          `[data-compact-mega-trigger="${lastDrilldownKeyRef.current}"]`,
        );
        if (trigger) {
          trigger.focus();
          return;
        }
      }

      const focusables = getFocusableElements(activeEl);
      focusables[0]?.focus();
    });

    return () => window.cancelAnimationFrame(frameId);
  }, [open, activePanel]);

  const handleOpenKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
      return;
    }

    if (event.key !== "Tab") return;

    const activePanelEl = panelRefs.current[activePanel];
    const panelFocusables = getFocusableElements(activePanelEl);
    const toggleButton = document.querySelector<HTMLElement>(
      'button[aria-controls="site-compact-mega"]',
    );
    const toggleVisible =
      toggleButton !== null &&
      toggleButton.getClientRects().length > 0 &&
      !toggleButton.hasAttribute("disabled");
    const trapElements = toggleVisible ? [toggleButton, ...panelFocusables] : panelFocusables;
    const nextTarget = getNextTrappedFocusTarget(
      trapElements,
      document.activeElement instanceof HTMLElement ? document.activeElement : null,
      event.shiftKey,
    );
    if (nextTarget) {
      event.preventDefault();
      nextTarget.focus();
    }
  });

  useEffect(() => {
    if (!open) return;
    window.addEventListener("keydown", handleOpenKeyDown);
    return () => window.removeEventListener("keydown", handleOpenKeyDown);
  }, [open]);

  const handleCollapseChange = useEffectEvent((matches: boolean) => {
    if (matches && open) {
      onClose();
    }
  });

  useEffect(() => {
    const media = window.matchMedia(collapseQuery);
    const onChange = () => handleCollapseChange(media.matches);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, [collapseQuery]);

  return (
    <>
      <div
        id="site-compact-mega"
        role={open ? "dialog" : undefined}
        aria-modal={open ? true : undefined}
        aria-label={open ? exploreLabel : undefined}
        // Only the inner panel may scroll. Focusing its first item would scroll
        // an overflow-hidden wrapper while its height is still near zero.
        className="overflow-clip"
        style={{
          height: open ? panelHeights[activePanel] : 0,
          maxHeight: "calc(100dvh - var(--site-nav-height))",
          transition: SITE_MEGA_PANEL_HEIGHT_TRANSITION,
        }}
      >
        <div className={cn("relative", frameClass)}>
          {panelKeys.map((key) => {
            const isOpen = open && activePanel === key;
            const isVisible = visibleKey === key;
            const menu = key === "root" ? undefined : menus.find((item) => item.key === key);
            if (key !== "root" && !menu) return null;
            return (
              <div
                key={key}
                ref={(el) => {
                  panelRefs.current[key] = el;
                }}
                aria-hidden={!isOpen}
                inert={isOpen ? undefined : true}
                className={cn(
                  "absolute inset-x-0 top-0 max-h-[calc(100dvh-var(--site-nav-height))] overflow-y-auto overscroll-contain pb-10 pt-6 transition-opacity duration-[250ms] ease-out",
                  isVisible ? "opacity-100" : "invisible opacity-0",
                  !isOpen && "pointer-events-none",
                )}
              >
                {key === "root" || !menu ? (
                  <CompactRootPanel
                    menus={menus}
                    exploreLabel={exploreLabel}
                    rootExtra={rootExtra}
                    onOpenMenu={(menuKey) => {
                      lastDrilldownKeyRef.current = menuKey;
                      setPanel(menuKey);
                    }}
                  />
                ) : (
                  <CompactNestedPanel
                    menu={menu}
                    backLabel={backLabel}
                    onBack={() => setPanel("root")}
                    onNavigate={() => {
                      skipFocusRestoreRef.current = true;
                      onClose();
                    }}
                  />
                )}
              </div>
            );
          })}
        </div>
      </div>
      {overlayTarget
        ? createPortal(
            <div
              aria-hidden="true"
              onClick={onClose}
              className={cn(
                "fixed inset-0 z-30 bg-black/50 backdrop-blur-md transition-opacity duration-300",
                open ? "opacity-100" : "pointer-events-none opacity-0",
              )}
            />,
            overlayTarget,
          )
        : null}
    </>
  );
}

function CompactRootPanel({
  menus,
  exploreLabel,
  rootExtra,
  onOpenMenu,
}: {
  menus: SiteNavMenu[];
  exploreLabel: string;
  rootExtra?: ReactNode;
  onOpenMenu: (key: SiteNavMenuKey) => void;
}) {
  return (
    <>
      {menus.length > 0 ? (
        <>
          <p className={`text-[13px] ${FONT_WEIGHT_NORMAL} leading-none text-site-muted`}>
            {exploreLabel}
          </p>
          <ul className="mt-4 flex flex-col items-start gap-2">
            {menus.map((menu) => (
              <li key={menu.key}>
                <button
                  type="button"
                  data-compact-mega-trigger={menu.key}
                  onClick={() => onOpenMenu(menu.key)}
                  className={COMPACT_MEGA_ITEM_CLASS}
                >
                  {menu.trigger}
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {rootExtra ? <div className={menus.length > 0 ? "mt-6" : undefined}>{rootExtra}</div> : null}
    </>
  );
}

function CompactNestedPanel({
  menu,
  backLabel,
  onBack,
  onNavigate,
}: {
  menu: SiteNavMenu;
  backLabel: string;
  onBack: () => void;
  onNavigate: () => void;
}) {
  return (
    <>
      <button
        type="button"
        onClick={onBack}
        className={cn(
          `inline-flex items-center gap-2 rounded-sm text-[20px] ${FONT_WEIGHT_NORMAL} leading-[1.2] tracking-[-0.01em] text-foreground`,
          "cursor-pointer transition-colors duration-150 hover:text-foreground/60",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
        )}
      >
        <ArrowLeft className="size-4 rtl:scale-x-[-1]" aria-hidden strokeWidth={1.75} />
        {backLabel}
      </button>
      <ul className="mt-4 flex flex-col items-start gap-2">
        {menu.links.map((link) => (
          <li key={link.href}>
            {isInternalNextRouteHref(link.href, link.external) ? (
              <Link href={link.href} onClick={onNavigate} className={COMPACT_MEGA_ITEM_CLASS}>
                {protectBrandTokens(link.label)}
              </Link>
            ) : (
              <a
                href={link.href}
                onClick={onNavigate}
                {...(link.external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
                className={COMPACT_MEGA_ITEM_CLASS}
              >
                {protectBrandTokens(link.label)}
              </a>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}
