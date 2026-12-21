import {
  forwardRef,
  useLayoutEffect,
  useState,
  type ComponentPropsWithoutRef,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";

import { useSidebarScrollFade } from "../chrome/use-sidebar-scroll-fade.js";
import { cn } from "../cn.js";
import { ScrollArea } from "../scroll-area.js";
import { scrollAreaViewport } from "./use-sticky-header-pinned.js";

export const STICKY_HEADER_HEIGHT = 26;
export const STICKY_HEADER_FADE = STICKY_HEADER_HEIGHT + 6;
export const SCROLL_EDGE_FADE = 20;

const HEADER_MASK = `radial-gradient(ellipse 225% ${STICKY_HEADER_FADE}px at center top, transparent 28%, #0001 56%, #0006 76%, black)`;

function edgeMask(top: boolean, bottom: boolean, docked: boolean): CSSProperties {
  const fade = (edge: string) =>
    `radial-gradient(ellipse 150% ${SCROLL_EDGE_FADE}px at center ${edge}, transparent, black)`;
  return {
    maskImage:
      [docked ? HEADER_MASK : top && fade("top"), bottom && fade("bottom")]
        .filter(Boolean)
        .join(", ") || "none",
    maskComposite: "intersect",
  };
}

type StickySection = {
  label: string;
  rows: ReactNode;
};

type StickyScrollAreaProps = Omit<ComponentPropsWithoutRef<typeof ScrollArea>, "children"> & {
  sections: readonly StickySection[];
  /** Wrap the sections in the list's focus manager or append ungrouped rows. */
  children?: (sections: ReactNode) => ReactNode;
  headerClassName?: string;
  headingLevel?: number;
  fadeEdges?: boolean;
};

function useDockedSection(frame: RefObject<HTMLDivElement | null>, sectionKey: string) {
  const [dockedIndex, setDockedIndex] = useState(-1);

  // CSS follows the sticky slot on the compositor. The observer only hands
  // off the label, so it never has to animate or predict a scroll offset.
  useLayoutEffect(() => {
    const viewport = scrollAreaViewport(frame.current);
    if (!viewport || !sectionKey || !window.CSS?.supports?.("top", "anchor(top)")) return;
    const groups = Array.from(viewport.querySelectorAll<HTMLElement>("[data-sticky-section]"));
    const sync = () => {
      const top = viewport.getBoundingClientRect().top;
      setDockedIndex(
        groups.findIndex((group) => {
          const bounds = group.getBoundingClientRect();
          return bounds.top < top && bounds.bottom > top;
        }),
      );
    };
    const observer = new IntersectionObserver(sync, { root: viewport, threshold: [0, 1] });
    for (const group of groups) {
      // Observe the end as well as the start: a list may continue with
      // ordinary rows after its last sticky section.
      observer.observe(group);
      observer.observe(group.firstElementChild!);
    }
    return () => observer.disconnect();
  }, [frame, sectionKey]);

  return dockedIndex;
}

/**
 * Sticky text labels with a transparent fade. The forwarded ref still points
 * to the ScrollArea, while the outer frame owns sizing and the anchored label.
 */
export const StickyScrollArea = forwardRef<HTMLDivElement, StickyScrollAreaProps>(
  function StickyScrollArea(
    {
      sections,
      children,
      headerClassName,
      headingLevel,
      fadeEdges = false,
      className,
      style,
      viewportStyle,
      ...props
    },
    ref,
  ) {
    const sectionKey = sections.map(({ label }) => label).join("\0");
    const { scrollFadeRegionRef, scrollEdgeFades } = useSidebarScrollFade(
      !fadeEdges && !sections.length,
      sectionKey,
    );
    const pinned = useDockedSection(scrollFadeRegionRef, sectionKey);
    const dockedIndex = scrollEdgeFades.top ? pinned : -1;
    const dockedLabel = sections[dockedIndex]?.label;

    // Elastic overscroll moves the entire viewport's contents, including
    // sticky slots and view timelines. At the bottom keep the mask outside
    // with the label. Elsewhere a local mask lets the next heading pass.
    const maskAtRoot = !!dockedLabel && !scrollEdgeFades.bottom;
    const header = cn(
      "flex items-center px-2 text-[12px] leading-4 font-normal text-muted-foreground",
      headerClassName,
    );

    const groups = sections.map(({ label, rows }, index) => {
      const docked = index === dockedIndex;
      return (
        <div key={label} role="group" aria-label={label} data-sticky-section="">
          <div aria-hidden className="pointer-events-none -mb-px h-px" />
          <div
            role={headingLevel ? "heading" : undefined}
            aria-level={headingLevel}
            aria-hidden={!headingLevel}
            className={cn("spirit-dock-header z-10", header)}
            style={{
              height: STICKY_HEADER_HEIGHT,
              anchorName: docked ? "--sticky-section-header" : undefined,
            }}
          >
            <span className={docked ? "opacity-0" : undefined}>{label}</span>
          </div>
          {/* The fade docks at the label's top. Focus scroll padding
              reserves the whole header independently of this clip. */}
          <div
            className="spirit-dock-clip [--spirit-dock-clip-inset:0px]"
            style={{
              marginTop: -STICKY_HEADER_HEIGHT,
              maskImage: docked && maskAtRoot ? undefined : HEADER_MASK,
            }}
          >
            <div style={{ paddingTop: STICKY_HEADER_HEIGHT }}>{rows}</div>
          </div>
        </div>
      );
    });

    return (
      <div
        ref={scrollFadeRegionRef}
        className={cn("relative min-w-0 overflow-hidden", className)}
        style={{ ...style, anchorScope: "--sticky-section-header" }}
      >
        <ScrollArea
          {...props}
          ref={ref}
          className="h-full"
          style={edgeMask(
            fadeEdges && !sections.length && scrollEdgeFades.top,
            fadeEdges && scrollEdgeFades.bottom,
            maskAtRoot,
          )}
          viewportStyle={{
            scrollPaddingTop: sections.length ? STICKY_HEADER_FADE : 0,
            ...viewportStyle,
          }}
        >
          <div className="overflow-y-clip">{children ? children(groups) : groups}</div>
        </ScrollArea>
        {dockedLabel && (
          <div
            aria-hidden
            className={cn("pointer-events-none absolute z-10", header)}
            style={{
              positionAnchor: "--sticky-section-header",
              top: "anchor(top)",
              left: "anchor(left)",
              width: "anchor-size(width)",
              height: STICKY_HEADER_HEIGHT,
            }}
          >
            {dockedLabel}
          </div>
        )}
      </div>
    );
  },
);
