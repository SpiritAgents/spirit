export interface HeadingPosition {
  id: string;
  top: number;
  height: number;
}

export const DEFAULT_SITE_NAV_HEIGHT_PX = 60;
export const DOCS_TOC_READING_GAP_PX = 32;

export function parseCssLengthPx(value: string, rootFontSizePx: number): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;

  const match = /^([+-]?(?:\d+\.?\d*|\.\d+))(px|rem)$/iu.exec(trimmed);
  if (!match) return null;

  const numeric = Number.parseFloat(match[1]);
  if (!Number.isFinite(numeric) || numeric <= 0) return null;

  const unit = match[2].toLowerCase();
  if (unit === "px") return numeric;

  const baseFontSize = Number.isFinite(rootFontSizePx) && rootFontSizePx > 0 ? rootFontSizePx : 16;
  return numeric * baseFontSize;
}

export function computeReadingOffsetPx(
  navHeightRaw: string,
  rootFontSizePx: number,
  fallbackNavPx = DEFAULT_SITE_NAV_HEIGHT_PX,
  extraOffsetPx = DOCS_TOC_READING_GAP_PX,
): number {
  const navPx = parseCssLengthPx(navHeightRaw, rootFontSizePx) ?? fallbackNavPx;
  return navPx + extraOffsetPx;
}

export function resolveActiveHeadingId(
  headings: readonly HeadingPosition[],
  offsetPx: number,
  fallbackId: string | null = null,
): string | null {
  if (headings.length === 0) return fallbackId;
  let current = fallbackId ?? headings[0].id;
  for (const heading of headings) {
    const slack = Math.max(heading.height, 16);
    if (heading.top <= offsetPx + slack) {
      current = heading.id;
    }
  }
  return current;
}

export interface MinimalMutationObserver {
  observe(target: Node, options?: MutationObserverInit): void;
  disconnect(): void;
}

export type MinimalMutationObserverCtor = new (callback: () => void) => MinimalMutationObserver;

export function observeUntilElement(
  root: Node,
  findElement: () => Element | null,
  onFound: () => void,
  ObserverCtor: MinimalMutationObserverCtor = MutationObserver,
): () => void {
  if (findElement()) {
    return () => {};
  }
  const observer = new ObserverCtor(() => {
    if (!findElement()) return;
    observer.disconnect();
    onFound();
  });
  observer.observe(root, { childList: true, subtree: true });
  return () => observer.disconnect();
}
