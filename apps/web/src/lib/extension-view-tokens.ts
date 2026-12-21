export interface HostDocumentChrome {
  htmlClassName: string;
  htmlStyle: string;
}

export interface HostThemeSnapshot extends HostDocumentChrome {
  cssText: string;
}

/** Share resolved design tokens, not the host application's component stylesheet. */
export function collectHostThemeCssText(doc: Document = document): string {
  const computed = doc.defaultView?.getComputedStyle(doc.documentElement);
  if (!computed) return "";
  const declarations: string[] = [];
  for (let index = 0; index < computed.length; index += 1) {
    const name = computed[index];
    if (name?.startsWith("--")) {
      declarations.push(`${name}:${computed.getPropertyValue(name)};`);
    }
  }
  for (const name of ["font-family", "font-size", "color-scheme"]) {
    const value = computed.getPropertyValue(name);
    if (value) declarations.push(`${name}:${value};`);
  }
  return `:root{${declarations.join("")}}`;
}

export function collectHostDocumentChrome(doc: Document = document): HostDocumentChrome {
  return {
    htmlClassName: doc.documentElement.className,
    htmlStyle: doc.documentElement.getAttribute("style") ?? "",
  };
}

interface SharedThemeObserverEntry {
  observer: MutationObserver;
  listeners: Set<() => void>;
  snapshot: HostThemeSnapshot | null;
}

const sharedThemeObservers = new WeakMap<Document, SharedThemeObserverEntry>();

/**
 * Returns the current host chrome and resolved theme token CSS, sharing a single
 * computed snapshot across all active extension frames while a document observer is mounted.
 */
export function getSharedHostThemeSnapshot(doc: Document = document): HostThemeSnapshot {
  const chrome = collectHostDocumentChrome(doc);
  const entry = sharedThemeObservers.get(doc);
  if (
    entry?.snapshot &&
    entry.snapshot.htmlClassName === chrome.htmlClassName &&
    entry.snapshot.htmlStyle === chrome.htmlStyle
  ) {
    return entry.snapshot;
  }
  const snapshot: HostThemeSnapshot = {
    ...chrome,
    cssText: collectHostThemeCssText(doc),
  };
  if (entry) {
    entry.snapshot = snapshot;
  }
  return snapshot;
}

/**
 * Shares one module-level MutationObserver on `doc.documentElement` across all mounted
 * extension iframes instead of attaching a separate observer and recomputing CSS tokens per frame.
 */
export function subscribeHostThemeChanges(
  listener: () => void,
  doc: Document = document,
): () => void {
  let entry = sharedThemeObservers.get(doc);
  if (!entry) {
    const listeners = new Set<() => void>();
    const observer = new MutationObserver(() => {
      const current = sharedThemeObservers.get(doc);
      if (!current) {
        return;
      }
      current.snapshot = null;
      for (const notify of Array.from(current.listeners)) {
        notify();
      }
    });
    observer.observe(doc.documentElement, {
      attributes: true,
      attributeFilter: ["class", "style"],
    });
    entry = { observer, listeners, snapshot: null };
    sharedThemeObservers.set(doc, entry);
  }
  entry.listeners.add(listener);

  return () => {
    const current = sharedThemeObservers.get(doc);
    if (!current) {
      return;
    }
    current.listeners.delete(listener);
    if (current.listeners.size === 0) {
      current.observer.disconnect();
      current.snapshot = null;
      sharedThemeObservers.delete(doc);
    }
  };
}
