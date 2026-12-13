/** Same-document markdown anchor href such as `#desktop`. */
export function isMarkdownFragmentHref(href: string): boolean {
  const trimmed = href.trim();
  return trimmed.startsWith("#") && trimmed.length > 1;
}

export function decodeMarkdownFragmentId(fragmentHref: string): string | null {
  const raw = fragmentHref.trim().slice(1);
  if (!raw) {
    return null;
  }
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function resolveMarkdownFragmentTarget(
  fragmentHref: string,
  container: ParentNode,
): HTMLElement | null {
  const id = decodeMarkdownFragmentId(fragmentHref);
  if (!id) {
    return null;
  }
  const target = container.querySelector(`#${CSS.escape(id)}`);
  return target instanceof HTMLElement ? target : null;
}

function prefersReducedMotion(): boolean {
  if (
    typeof document !== "undefined" &&
    document.documentElement.classList.contains("spirit-reduce-motion")
  ) {
    return true;
  }
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }
  return false;
}

export function scrollMarkdownFragmentIntoView(fragmentHref: string, anchor: HTMLElement): boolean {
  if (!isMarkdownFragmentHref(fragmentHref)) {
    return false;
  }
  const markdownRoot = anchor.closest("[data-spirit-markdown-root]");
  const scrollViewport = anchor.closest("[data-radix-scroll-area-viewport]");
  const target =
    (markdownRoot ? resolveMarkdownFragmentTarget(fragmentHref, markdownRoot) : null) ??
    (scrollViewport ? resolveMarkdownFragmentTarget(fragmentHref, scrollViewport) : null) ??
    resolveMarkdownFragmentTarget(fragmentHref, document);
  if (!target) {
    return false;
  }
  target.scrollIntoView({
    behavior: prefersReducedMotion() ? "auto" : "smooth",
    block: "start",
  });
  return true;
}
