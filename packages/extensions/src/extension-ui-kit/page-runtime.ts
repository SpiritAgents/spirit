type ExtensionPageIdentity = {
  channelId: string;
  extensionId: string;
  contributionId: string;
  instanceId: string;
};

type ExtensionPageContext = ExtensionPageIdentity & {
  initialParams?: unknown;
  params?: unknown;
  locale: string;
  dir?: "ltr" | "rtl";
  scope: unknown;
  workspaceRoot: string;
  sessionKey: string;
  visible: boolean;
  theme: {
    htmlClassName: string;
    htmlStyle: string;
    cssText: string;
    useTranslucency?: boolean;
  };
};

const rawPathSegments = location.pathname.split("/").filter(Boolean);
// Web Host serves extension pages under `/api/extension-ui/s/<grantToken>/{page|view|tab}/...`,
// whereas Electron serves them under `spirit://extension-ui/{page|view|tab}/...`.
const pathSegments =
  rawPathSegments[0] === "api" &&
  rawPathSegments[1] === "extension-ui" &&
  rawPathSegments[2] === "s" &&
  rawPathSegments.length >= 4
    ? rawPathSegments.slice(4)
    : rawPathSegments;
const surface = pathSegments[0];
let closed = false;
let mounted = false;
const identity: ExtensionPageIdentity = {
  extensionId: decodeURIComponent(pathSegments[1] ?? ""),
  contributionId: decodeURIComponent(pathSegments[2] ?? ""),
  instanceId: decodeURIComponent(pathSegments[3] ?? ""),
  channelId: new URLSearchParams(location.search).get("channelId") ?? "",
};
let currentContext: ExtensionPageContext | undefined;
let requested = false;
let resolveReady: ((context: ExtensionPageContext) => void) | undefined;
const readyPromise = new Promise<ExtensionPageContext>((resolve) => {
  resolveReady = resolve;
});
const contextListeners = new Set<(context: ExtensionPageContext) => void>();

function post(type: string, payload: Record<string, unknown> = {}): void {
  parent.postMessage({ type, ...identity, ...payload }, "*");
}

function ready(): Promise<ExtensionPageContext> {
  if (!requested) {
    requested = true;
    if (surface === "page") connectSidebarPage();
    else post("spirit-extension-page-ready-request");
  }
  return readyPromise;
}

const RTL_LANGUAGE_SUBTAGS = new Set([
  "ar",
  "he",
  "iw",
  "fa",
  "ur",
  "ps",
  "sd",
  "ug",
  "yi",
  "dv",
  "ckb",
  "syr",
  "nqo",
]);
const RTL_SCRIPT_SUBTAGS = new Set(["arab", "hebr", "syrc", "thaa", "nkoo", "adlm"]);

function resolveDocumentDirection(locale: string, dir?: "ltr" | "rtl"): "ltr" | "rtl" {
  if (dir === "ltr" || dir === "rtl") {
    return dir;
  }
  const normalized = locale.trim().split(/[@.]/u)[0]?.replace(/_/g, "-").toLowerCase();
  if (!normalized) {
    return "ltr";
  }
  const subtags = normalized.split("-");
  const primary = subtags[0];
  if (!primary || !/^[a-z]{2,3}$/u.test(primary)) {
    return "ltr";
  }
  for (let index = 1; index < subtags.length; index += 1) {
    const subtag = subtags[index]!;
    if (subtag.length === 1) {
      break;
    }
    if (/^[a-z]{4}$/u.test(subtag)) {
      return RTL_SCRIPT_SUBTAGS.has(subtag) ? "rtl" : "ltr";
    }
  }
  return RTL_LANGUAGE_SUBTAGS.has(primary) ? "rtl" : "ltr";
}

const NATIVE_TRANSLUCENT_BACKDROP_ATTR = "data-spirit-native-translucent-backdrop";
const OPAQUE_ALPHA_THRESHOLD = 0.999;
const DARK_APPEARANCE_SELECTOR = '.dark, [data-spirit-appearance="dark"]';
const TRANSLUCENT_TEXT_BLEND_SELECTOR = [
  ".text-muted-foreground",
  ".text-foreground-subtle",
  ".text-chrome-secondary-label",
  ".text-translucent-blend",
  '[class^="text-muted-foreground/"]',
  '[class*=" text-muted-foreground/"]',
  '[class^="dark:text-muted-foreground/"]',
  '[class*=" dark:text-muted-foreground/"]',
  '[class^="text-foreground-subtle/"]',
  '[class*=" text-foreground-subtle/"]',
  '[class^="dark:text-foreground-subtle/"]',
  '[class*=" dark:text-foreground-subtle/"]',
  '[class^="text-chrome-secondary-label/"]',
  '[class*=" text-chrome-secondary-label/"]',
  '[class^="dark:text-chrome-secondary-label/"]',
  '[class*=" dark:text-chrome-secondary-label/"]',
  ".placeholder\\:text-foreground-subtle",
  ".placeholder\\:text-muted-foreground",
  '[data-spirit-translucent-text="true"]',
].join(", ");
const EXCLUDED_BG_SURFACE_PREFIXES = [
  "bg-background",
  "bg-card",
  "bg-popover",
  "bg-muted",
  "bg-secondary",
  "bg-accent",
  "bg-chrome-background",
  "bg-composer-surface",
];
const EXCLUDED_BG_SURFACE_SELECTOR = EXCLUDED_BG_SURFACE_PREFIXES.flatMap((token) => [
  `[class~="${token}"]`,
  `[class^="${token}/"]`,
  `[class*=" ${token}/"]`,
]).join(", ");
const OBSERVED_BODY_ATTRIBUTES = [
  "class",
  "style",
  "data-spirit-content-translucency",
  "data-spirit-appearance",
  "data-spirit-translucent-text",
  "data-spirit-no-plus-lighter",
  "data-state",
  "data-open",
];
const OBSERVED_LIGHT_BODY_ATTRIBUTES = ["class", "data-spirit-appearance"];

const FUNCTIONAL_COLOR_RE = /^(rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(([\s\S]*)\)$/i;
const CSS_NUMBER_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
const CSS_COLOR_COMPONENT_RE =
  /^(?:none|[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?(?:%|deg|rad|grad|turn)?)$/i;
const CSS_COLOR_SPACE_RE = /^(?:[a-z][a-z0-9-]*|--[a-z0-9_-]+)$/i;
const ZERO_SIZE_AXIS_RE =
  /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)(?:%|px|em|rem|vw|vh|vmin|vmax|ch|ex|cm|mm|in|pt|pc)?$/i;
const GRADIENT_LAYER_RE = /^(?:repeating-)?(?:linear|radial|conic)-gradient\(([\s\S]*)\)$/i;
const GRADIENT_COLOR_RE =
  /(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^)]*\)|#[0-9a-f]{3,8}\b/gi;
const UNRESOLVABLE_GRADIENT_COLOR_RE = /\b(?:transparent|currentcolor)\b|(?:color-mix|var)\(/i;
const RELEVANT_STYLE_PROPERTY_RE =
  /^(?:all$|(?:-webkit-)?background(?:$|-)|--(?!skeleton-shimmer(?:$|-)))/i;

function parseAlphaValue(raw: string): number {
  const token = raw.trim().toLowerCase();
  if (!token || token === "none") return 0;
  if (token.endsWith("%")) {
    const numStr = token.slice(0, -1);
    if (!CSS_NUMBER_RE.test(numStr)) return 0;
    const pct = Number.parseFloat(numStr);
    if (!Number.isFinite(pct)) return 0;
    return Math.min(1, Math.max(0, pct / 100));
  }
  if (!CSS_NUMBER_RE.test(token)) return 0;
  const num = Number.parseFloat(token);
  if (!Number.isFinite(num)) return 0;
  return Math.min(1, Math.max(0, num));
}

function areValidColorChannels(fnName: string, tokens: string[]): boolean {
  if (fnName === "color") {
    return (
      tokens.length >= 4 &&
      CSS_COLOR_SPACE_RE.test(tokens[0]!) &&
      tokens.slice(1).every((token) => CSS_COLOR_COMPONENT_RE.test(token))
    );
  }
  return tokens.length === 3 && tokens.every((token) => CSS_COLOR_COMPONENT_RE.test(token));
}

function parseCssAlpha(color: string | null | undefined): number {
  if (!color) return 0;
  const trimmed = color.trim().toLowerCase();
  if (!trimmed || trimmed === "transparent" || trimmed === "none") return 0;
  if (trimmed.startsWith("#")) {
    const hex = trimmed.slice(1);
    if (/^[0-9a-f]{3}$/.test(hex) || /^[0-9a-f]{6}$/.test(hex)) return 1;
    if (/^[0-9a-f]{4}$/.test(hex)) return Number.parseInt(hex[3]! + hex[3]!, 16) / 255;
    if (/^[0-9a-f]{8}$/.test(hex)) return Number.parseInt(hex.slice(6, 8), 16) / 255;
    return 0;
  }
  const match = FUNCTIONAL_COLOR_RE.exec(trimmed);
  if (!match) return 0;
  const fnName = match[1]!;
  const body = match[2]!.trim();
  if (!body) return 0;

  if (body.includes("/")) {
    const slashParts = body.split("/");
    if (slashParts.length !== 2) return 0;
    const channelPart = slashParts[0]!.trim();
    if (!channelPart || channelPart.includes(",")) return 0;
    const channelTokens = channelPart.split(/\s+/);
    if (!areValidColorChannels(fnName, channelTokens)) return 0;
    return parseAlphaValue(slashParts[1]!);
  }

  if (body.includes(",")) {
    if (fnName !== "rgb" && fnName !== "rgba" && fnName !== "hsl" && fnName !== "hsla") {
      return 0;
    }
    const parts = body.split(",").map((part) => part.trim());
    if (parts.length !== 3 && parts.length !== 4) return 0;
    if (!areValidColorChannels(fnName, parts.slice(0, 3))) return 0;
    return parts.length === 4 ? parseAlphaValue(parts[3]!) : 1;
  }

  const spaceTokens = body.split(/\s+/);
  return areValidColorChannels(fnName, spaceTokens) ? 1 : 0;
}

function splitTopLevelCommas(value: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (ch === "(") {
      depth += 1;
    } else if (ch === ")") {
      depth = Math.max(0, depth - 1);
    } else if (ch === "," && depth === 0) {
      parts.push(value.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = value.slice(start).trim();
  if (tail) {
    parts.push(tail);
  }
  return parts;
}

function getLayerToken(layers: string[], layerIndex: number): string {
  if (layers.length === 0) return "";
  return (layers[layerIndex % layers.length] ?? layers[0] ?? "").trim().toLowerCase();
}

function parseRepeatAxes(raw: string): [string, string] | null {
  if (!raw) return ["repeat", "repeat"];
  if (raw === "repeat-x") return ["repeat", "no-repeat"];
  if (raw === "repeat-y") return ["no-repeat", "repeat"];
  const parts = raw.split(/\s+/);
  const isAxisKeyword = (token: string) =>
    token === "repeat" || token === "round" || token === "space" || token === "no-repeat";
  if (parts.length === 1 && isAxisKeyword(parts[0]!)) {
    return [parts[0]!, parts[0]!];
  }
  if (parts.length === 2 && isAxisKeyword(parts[0]!) && isAxisKeyword(parts[1]!)) {
    return [parts[0]!, parts[1]!];
  }
  return null;
}

function isFullBoxSizeAxis(token: string): boolean {
  if (token === "auto") return true;
  if (token.endsWith("%")) {
    const numStr = token.slice(0, -1);
    if (!CSS_NUMBER_RE.test(numStr)) return false;
    return Number.parseFloat(numStr) >= 100;
  }
  return false;
}

function isZeroSizeAxis(token: string): boolean {
  const match = ZERO_SIZE_AXIS_RE.exec(token);
  return match !== null && Number.parseFloat(match[1]!) <= 0;
}

function isFullBoxBackgroundLayer(
  layerIndex: number,
  style: Pick<CSSStyleDeclaration, "backgroundSize" | "backgroundRepeat">,
): boolean {
  const repeatLayers = style.backgroundRepeat ? splitTopLevelCommas(style.backgroundRepeat) : [];
  const repeatAxes = parseRepeatAxes(getLayerToken(repeatLayers, layerIndex));
  if (!repeatAxes) return false;

  const sizeLayers = style.backgroundSize ? splitTopLevelCommas(style.backgroundSize) : [];
  const size = getLayerToken(sizeLayers, layerIndex);
  if (!size || size === "cover") return true;

  const sizeParts = size.split(/\s+/);
  let sizeX: string;
  let sizeY: string;
  if (sizeParts.length === 1) {
    sizeX = sizeParts[0]!;
    sizeY = "auto";
  } else if (sizeParts.length === 2) {
    sizeX = sizeParts[0]!;
    sizeY = sizeParts[1]!;
  } else {
    return false;
  }

  if (isZeroSizeAxis(sizeX) || isZeroSizeAxis(sizeY)) return false;

  const xCovered =
    repeatAxes[0] === "repeat" || repeatAxes[0] === "round" || isFullBoxSizeAxis(sizeX);
  const yCovered =
    repeatAxes[1] === "repeat" || repeatAxes[1] === "round" || isFullBoxSizeAxis(sizeY);
  return xCovered && yCovered;
}

function hasOpaqueBackdropStyle(
  style: CSSStyleDeclaration & { webkitBackgroundClip?: string },
): boolean {
  if (parseCssAlpha(style.backgroundColor) >= OPAQUE_ALPHA_THRESHOLD) return true;
  const bgImage = style.backgroundImage;
  if (!bgImage || bgImage === "none") return false;
  const clipLayers = style.backgroundClip ? splitTopLevelCommas(style.backgroundClip) : [];
  const webkitClipLayers = style.webkitBackgroundClip
    ? splitTopLevelCommas(style.webkitBackgroundClip)
    : [];
  const layers = splitTopLevelCommas(bgImage);
  for (let i = 0; i < layers.length; i += 1) {
    if (getLayerToken(clipLayers, i) === "text" || getLayerToken(webkitClipLayers, i) === "text") {
      continue;
    }
    const layer = layers[i]!;
    const match = GRADIENT_LAYER_RE.exec(layer);
    if (!match) continue;
    if (!isFullBoxBackgroundLayer(i, style)) continue;
    const args = match[1]!;
    if (UNRESOLVABLE_GRADIENT_COLOR_RE.test(args)) continue;
    const tokens = args.match(GRADIENT_COLOR_RE);
    if (!tokens || tokens.length < 2) continue;
    if (tokens.every((t) => parseCssAlpha(t) >= OPAQUE_ALPHA_THRESHOLD)) return true;
  }
  return false;
}

function resolveExtensionHtmlClassName(htmlClassName: string, useTranslucency?: boolean): string {
  if (useTranslucency === true) {
    return htmlClassName;
  }
  return htmlClassName
    .split(/\s+/)
    .filter((token) => token && token !== "spirit-desktop-translucency")
    .join(" ");
}

function isElementNode(node: Node | null | undefined): node is Element {
  if (!node) return false;
  if (node.nodeType === 1) return true;
  return node.nodeType === undefined && typeof (node as Element).tagName === "string";
}

function getClassTokens(
  el: Element | { className?: unknown; getAttribute?: (name: string) => string | null },
): string[] {
  const raw =
    typeof el.className === "string"
      ? el.className
      : typeof el.getAttribute === "function"
        ? (el.getAttribute("class") ?? "")
        : "";
  return raw ? raw.trim().split(/\s+/) : [];
}

function isNativeTranslucencyActive(): boolean {
  const root = document.documentElement;
  if (!root) return false;
  const tokens = getClassTokens(root);
  return tokens.includes("spirit-desktop-native") && tokens.includes("spirit-desktop-translucency");
}

function matchesDarkAppearance(el: Element): boolean {
  if (typeof el.matches === "function") {
    return el.matches(DARK_APPEARANCE_SELECTOR);
  }
  return (
    getClassTokens(el).includes("dark") ||
    (typeof el.getAttribute === "function" && el.getAttribute("data-spirit-appearance") === "dark")
  );
}

function hasDarkAppearance(): boolean {
  const root = document.documentElement;
  if (!root) return false;
  if (matchesDarkAppearance(root)) return true;
  if (typeof root.querySelector === "function") {
    return root.querySelector(DARK_APPEARANCE_SELECTOR) !== null;
  }
  if (typeof document.querySelector === "function") {
    return document.querySelector(DARK_APPEARANCE_SELECTOR) !== null;
  }
  return false;
}

function elementHasDarkAppearance(el: Element): boolean {
  return (
    matchesDarkAppearance(el) ||
    (typeof el.querySelector === "function" && el.querySelector(DARK_APPEARANCE_SELECTOR) !== null)
  );
}

function matchesExcludedBgSurface(el: Element): boolean {
  if (typeof el.matches === "function") {
    return el.matches(EXCLUDED_BG_SURFACE_SELECTOR);
  }
  const tokens = getClassTokens(el);
  return tokens.some((token) =>
    EXCLUDED_BG_SURFACE_PREFIXES.some(
      (prefix) => token === prefix || token.startsWith(`${prefix}/`),
    ),
  );
}

function isPlaceholderFormControl(el: Element): boolean {
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA";
}

function parentElementCrossingShadow(node: Element): Element | null {
  if (node.parentElement) return node.parentElement;
  const root = node.getRootNode?.();
  if (root && root.nodeType === 11 && "host" in root) {
    const host = (root as ShadowRoot).host;
    return isElementNode(host) ? host : null;
  }
  return null;
}

function hasElementNodes(nodes: ArrayLike<Node> | null | undefined): boolean {
  if (!nodes) return false;
  for (let i = 0; i < nodes.length; i += 1) {
    if (isElementNode(nodes[i])) return true;
  }
  return false;
}

function extractRelevantStyleSignature(styleText: string | null | undefined): string {
  if (!styleText) return "";
  const entries: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;

  const pushDeclaration = (raw: string) => {
    const colon = raw.indexOf(":");
    if (colon === -1) return;
    const prop = raw.slice(0, colon).trim().toLowerCase();
    if (!RELEVANT_STYLE_PROPERTY_RE.test(prop)) return;
    const val = raw.slice(colon + 1).trim();
    entries.push(`${prop}:${val}`);
  };

  for (let i = 0; i < styleText.length; i += 1) {
    const ch = styleText[i]!;
    if (quote) {
      if (ch === "\\" && i + 1 < styleText.length) {
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "(") {
      depth += 1;
    } else if (ch === ")") {
      depth = Math.max(0, depth - 1);
    } else if (ch === ";" && depth === 0) {
      pushDeclaration(styleText.slice(start, i));
      start = i + 1;
    }
  }
  if (start < styleText.length) {
    pushDeclaration(styleText.slice(start));
  }
  entries.sort();
  return entries.join(";");
}

function isRelevantStyleMutation(record: MutationRecord): boolean {
  const target = record.target;
  if (!isElementNode(target)) return false;
  if (
    (typeof target.hasAttribute === "function" &&
      target.hasAttribute("data-scroll-hover-keepalive")) ||
    (typeof target.getAttribute === "function" && target.getAttribute("data-slot") === "skeleton")
  ) {
    return false;
  }
  const currentStyle =
    typeof target.getAttribute === "function" ? target.getAttribute("style") : null;
  return (
    extractRelevantStyleSignature(record.oldValue) !== extractRelevantStyleSignature(currentStyle)
  );
}

function isRelevantDarkModeMutation(record: MutationRecord): boolean {
  if (record.type === "childList") {
    return hasElementNodes(record.addedNodes) || hasElementNodes(record.removedNodes);
  }
  if (record.type === "attributes") {
    if (record.attributeName === "style") {
      return isRelevantStyleMutation(record);
    }
    return true;
  }
  return false;
}

function doesLightModeMutationIntroduceDark(record: MutationRecord): boolean {
  if (record.type === "childList") {
    const addedNodes = record.addedNodes;
    if (!addedNodes) return false;
    for (let i = 0; i < addedNodes.length; i += 1) {
      const node = addedNodes[i];
      if (isElementNode(node) && elementHasDarkAppearance(node)) return true;
    }
    return false;
  }
  if (record.type === "attributes") {
    return isElementNode(record.target) && matchesDarkAppearance(record.target);
  }
  return false;
}

const MAX_DIRTY_BACKDROP_ROOTS = 64;
let backdropObserver: MutationObserver | null = null;
let backdropObserverMode: "none" | "light" | "dark" = "none";
let backdropRafId: number | null = null;
let backdropFullSyncNeeded = false;
let backdropNeedsCleanup = false;
const dirtyBackdropRoots = new Set<Element>();
let waitingForBackdropBody = false;
let reducedTransparencyQuery: MediaQueryList | null = null;

function cancelPendingBackdropSync(): void {
  if (backdropRafId !== null) {
    const cancelFrame =
      typeof window.cancelAnimationFrame === "function"
        ? window.cancelAnimationFrame.bind(window)
        : typeof cancelAnimationFrame === "function"
          ? cancelAnimationFrame
          : null;
    cancelFrame?.(backdropRafId);
    backdropRafId = null;
  }
  backdropFullSyncNeeded = false;
  backdropNeedsCleanup = false;
  dirtyBackdropRoots.clear();
}

function stopBackdropBodyObserver(): void {
  backdropObserver?.disconnect();
  backdropObserver = null;
  backdropObserverMode = "none";
}

function onBackdropDomContentLoaded(): void {
  waitingForBackdropBody = false;
  ensureBackdropDetection();
}

function attachBackdropDomContentLoaded(): void {
  if (!waitingForBackdropBody && typeof document.addEventListener === "function") {
    waitingForBackdropBody = true;
    document.addEventListener("DOMContentLoaded", onBackdropDomContentLoaded, { once: true });
  }
}

function detachBackdropDomContentLoaded(): void {
  if (waitingForBackdropBody) {
    waitingForBackdropBody = false;
    if (typeof document.removeEventListener === "function") {
      document.removeEventListener("DOMContentLoaded", onBackdropDomContentLoaded);
    }
  }
}

function onReducedTransparencyChange(): void {
  scheduleBackdropSync(true);
}

function attachReducedTransparencyListener(): void {
  if (reducedTransparencyQuery || typeof window.matchMedia !== "function") return;
  const query = window.matchMedia("(prefers-reduced-transparency: reduce)");
  if (!query) return;
  reducedTransparencyQuery = query;
  if (typeof query.addEventListener === "function") {
    query.addEventListener("change", onReducedTransparencyChange);
  }
}

function detachReducedTransparencyListener(): void {
  if (!reducedTransparencyQuery) return;
  if (typeof reducedTransparencyQuery.removeEventListener === "function") {
    reducedTransparencyQuery.removeEventListener("change", onReducedTransparencyChange);
  }
  reducedTransparencyQuery = null;
}

function clearBackdropAttributes(): void {
  if (typeof document.querySelectorAll === "function") {
    for (const el of document.querySelectorAll(`[${NATIVE_TRANSLUCENT_BACKDROP_ATTR}]`)) {
      el.removeAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR);
    }
  }
}

function stopBackdropDetection(): void {
  detachBackdropDomContentLoaded();
  detachReducedTransparencyListener();
  cancelPendingBackdropSync();
  stopBackdropBodyObserver();
  clearBackdropAttributes();
}

function markBackdropDirtyRoot(node: Element, needsCleanup: boolean): void {
  if (needsCleanup) backdropNeedsCleanup = true;
  if (backdropFullSyncNeeded) return;
  if (
    node === document.body ||
    node === document.documentElement ||
    typeof node.querySelectorAll !== "function"
  ) {
    backdropFullSyncNeeded = true;
    dirtyBackdropRoots.clear();
    return;
  }
  dirtyBackdropRoots.add(node);
  if (dirtyBackdropRoots.size > MAX_DIRTY_BACKDROP_ROOTS) {
    backdropFullSyncNeeded = true;
    dirtyBackdropRoots.clear();
  }
}

function collectDirtyBackdropMutations(records: readonly MutationRecord[]): boolean {
  let relevant = false;
  for (let i = 0; i < records.length; i += 1) {
    const record = records[i]!;
    if (!isRelevantDarkModeMutation(record)) continue;
    if (record.type === "childList") {
      const addedNodes = record.addedNodes;
      let addedElement = false;
      if (addedNodes) {
        for (let j = 0; j < addedNodes.length; j += 1) {
          const added = addedNodes[j];
          if (isElementNode(added)) {
            addedElement = true;
            relevant = true;
            markBackdropDirtyRoot(added, false);
          }
        }
      }
      // Removed nodes are detached so they need no attribute updates; only schedule a check if
      // dark appearance may have relied on a dark island inside the body rather than <html>.
      if (!addedElement && hasElementNodes(record.removedNodes)) {
        const root = document.documentElement;
        if (!root || !matchesDarkAppearance(root)) {
          relevant = true;
          backdropFullSyncNeeded = true;
          dirtyBackdropRoots.clear();
        }
      }
      continue;
    }
    if (record.type === "attributes" && isElementNode(record.target)) {
      relevant = true;
      const attr = record.attributeName;
      const canLoseSelectorMatch = attr === "class" || attr === "data-spirit-translucent-text";
      markBackdropDirtyRoot(record.target, canLoseSelectorMatch);
    }
  }
  return relevant;
}

function scheduleBackdropSync(fullSync = false): void {
  if (fullSync) {
    backdropFullSyncNeeded = true;
    dirtyBackdropRoots.clear();
  }
  if (closed || backdropRafId !== null) return;
  if (backdropObserverMode === "light") return;
  if (backdropObserverMode === "none" && (!isNativeTranslucencyActive() || !hasDarkAppearance())) {
    return;
  }
  const scheduleFrame =
    typeof window.requestAnimationFrame === "function"
      ? window.requestAnimationFrame.bind(window)
      : typeof requestAnimationFrame === "function"
        ? requestAnimationFrame
        : null;
  if (scheduleFrame) {
    backdropRafId = scheduleFrame(syncExtensionBackdrop);
  } else {
    syncExtensionBackdrop();
  }
}

function pruneDirtyBackdropRoots(roots: ReadonlySet<Element>): Element[] {
  const pruned: Element[] = [];
  for (const root of roots) {
    if ("isConnected" in root && root.isConnected === false) continue;
    let coveredByAncestor = false;
    let parent = parentElementCrossingShadow(root);
    while (parent) {
      if (roots.has(parent)) {
        coveredByAncestor = true;
        break;
      }
      parent = parentElementCrossingShadow(parent);
    }
    if (!coveredByAncestor) pruned.push(root);
  }
  return pruned;
}

function syncBackdropScope(
  scope: Document | Element,
  needsCleanup: boolean,
  isOpaque: (el: Element) => boolean,
): void {
  const visited = needsCleanup ? new Set<Element>() : null;
  const processCandidate = (el: Element): void => {
    if (el.tagName === "ASIDE" || el.hasAttribute("data-spirit-no-plus-lighter")) {
      if (el.hasAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)) {
        el.removeAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR);
      }
      return;
    }
    const isFormControl = isPlaceholderFormControl(el);
    if (!isFormControl && (matchesExcludedBgSurface(el) || isOpaque(el))) {
      if (el.hasAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)) {
        el.removeAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR);
      }
      return;
    }
    visited?.add(el);
    let current: Element | null = isFormControl ? el : parentElementCrossingShadow(el);
    let translucent = true;
    while (current) {
      if (isOpaque(current)) {
        translucent = false;
        break;
      }
      current = parentElementCrossingShadow(current);
    }
    const next = translucent ? "true" : "false";
    if (el.getAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR) !== next) {
      el.setAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR, next);
    }
  };

  const isElementScope = scope !== document;
  if (
    isElementScope &&
    typeof (scope as Element).matches === "function" &&
    (scope as Element).matches(TRANSLUCENT_TEXT_BLEND_SELECTOR)
  ) {
    processCandidate(scope as Element);
  }
  for (const el of scope.querySelectorAll(TRANSLUCENT_TEXT_BLEND_SELECTOR)) {
    processCandidate(el);
  }
  if (needsCleanup && visited) {
    if (
      isElementScope &&
      (scope as Element).hasAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR) &&
      !visited.has(scope as Element)
    ) {
      (scope as Element).removeAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR);
    }
    for (const el of scope.querySelectorAll(`[${NATIVE_TRANSLUCENT_BACKDROP_ATTR}]`)) {
      if (!visited.has(el)) {
        el.removeAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR);
      }
    }
  }
}

function syncExtensionBackdrop(): void {
  backdropRafId = null;
  const fullSync = backdropFullSyncNeeded || dirtyBackdropRoots.size === 0;
  const needsCleanup = fullSync || backdropNeedsCleanup;
  const roots = fullSync ? [] : pruneDirtyBackdropRoots(dirtyBackdropRoots);
  backdropFullSyncNeeded = false;
  backdropNeedsCleanup = false;
  dirtyBackdropRoots.clear();

  if (
    closed ||
    typeof document.querySelectorAll !== "function" ||
    typeof window.getComputedStyle !== "function"
  ) {
    return;
  }
  if (!isNativeTranslucencyActive()) {
    stopBackdropDetection();
    return;
  }
  if (!hasDarkAppearance()) {
    ensureBackdropDetection();
    return;
  }
  const opaqueCache = new WeakMap<Element, boolean>();
  const isOpaque = (el: Element): boolean => {
    if (opaqueCache.has(el)) return opaqueCache.get(el)!;
    const result = hasOpaqueBackdropStyle(window.getComputedStyle(el));
    opaqueCache.set(el, result);
    return result;
  };
  if (fullSync) {
    syncBackdropScope(document, true, isOpaque);
    return;
  }
  for (let i = 0; i < roots.length; i += 1) {
    syncBackdropScope(roots[i]!, needsCleanup, isOpaque);
  }
}

function ensureBackdropDetection(deferSync = false): void {
  const active = isNativeTranslucencyActive();
  if (closed || !active) {
    stopBackdropDetection();
    return;
  }
  attachReducedTransparencyListener();
  const darkActive = hasDarkAppearance();
  if (!document.body) {
    stopBackdropBodyObserver();
    attachBackdropDomContentLoaded();
    if (!darkActive) {
      cancelPendingBackdropSync();
      clearBackdropAttributes();
    }
    return;
  }
  detachBackdropDomContentLoaded();
  const desiredMode = darkActive ? "dark" : "light";
  const Observer =
    typeof window.MutationObserver === "function"
      ? window.MutationObserver
      : typeof MutationObserver === "function"
        ? MutationObserver
        : null;
  if (Observer && backdropObserverMode !== desiredMode) {
    stopBackdropBodyObserver();
    if (desiredMode === "light") {
      backdropObserver = new Observer((records) => {
        for (const record of records) {
          if (doesLightModeMutationIntroduceDark(record)) {
            ensureBackdropDetection(true);
            return;
          }
        }
      });
      backdropObserver.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: OBSERVED_LIGHT_BODY_ATTRIBUTES,
      });
    } else {
      backdropObserver = new Observer((records) => {
        if (collectDirtyBackdropMutations(records)) {
          scheduleBackdropSync();
        }
      });
      backdropObserver.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeOldValue: true,
        attributeFilter: OBSERVED_BODY_ATTRIBUTES,
      });
    }
    backdropObserverMode = desiredMode;
  }
  if (!darkActive) {
    cancelPendingBackdropSync();
    clearBackdropAttributes();
    return;
  }
  if (deferSync) {
    scheduleBackdropSync(true);
  } else {
    backdropFullSyncNeeded = true;
    dirtyBackdropRoots.clear();
    syncExtensionBackdrop();
  }
}

// Root padding bounds normal flow without moving fixed portals. Keep body
// backgrounds inside the page instead of propagating them to the window canvas.
const sidebarPageStyles = `
  :root {
    box-sizing: border-box;
    height: 100%;
    padding: var(--spirit-page-inset, 0px);
    background-image: linear-gradient(transparent, transparent);
  }
`;

let pageViewport: { width: number; height: number; inset?: string } | undefined;

type WindowOverlayGrant = {
  id: string;
  controller: AbortController;
  previousEscape: number;
  release(): Promise<void>;
};
let activeOverlay: WindowOverlayGrant | undefined;
let viewSizeObserver: ResizeObserver | undefined;
let pageHidden = false;

function reportViewSize() {
  if (closed || pageHidden || activeOverlay) return;
  post("spirit-extension-page-size", {
    height: Math.ceil(document.body.getBoundingClientRect().height),
  });
}

function syncViewSizeObserver() {
  if (!viewSizeObserver) return;
  // A queued height can reach the host after it restores the frame. Re-observing
  // requests a fresh measurement at layout time, even if the body hasn't changed.
  if (closed || pageHidden || activeOverlay) viewSizeObserver.disconnect();
  else viewSizeObserver.observe(document.body);
}

function revokeWindowOverlay() {
  const grant = activeOverlay;
  activeOverlay = undefined;
  grant?.controller.abort();
  syncViewSizeObserver();
}

function acceptWindowOverlay(id: string) {
  const controller = new AbortController();
  let releasing: Promise<void> | undefined;
  const release = () => {
    if (releasing) return releasing;
    if (controller.signal.aborted) return Promise.resolve();
    releasing = page.request("host.releaseWindowOverlay", { id }).then(
      () => {
        if (activeOverlay?.id === id) revokeWindowOverlay();
      },
      (error) => {
        releasing = undefined;
        throw error;
      },
    );
    return releasing;
  };
  activeOverlay = { id, controller, previousEscape: -Infinity, release };
  syncViewSizeObserver();
  return { signal: controller.signal, release };
}

// Capture before application listeners. A nested menu may consume one Escape.
// Bound the grace period for a handled second Escape to the current grant.
window.addEventListener(
  "keydown",
  (event) => {
    const grant = activeOverlay;
    if (!grant || event.key !== "Escape" || !event.isTrusted || event.isComposing || event.repeat)
      return;
    const repeated = event.timeStamp - grant.previousEscape < 1000;
    grant.previousEscape = event.timeStamp;
    const release = () => {
      if (activeOverlay === grant) void grant.release().catch(() => undefined);
    };
    setTimeout(() => {
      if (!event.defaultPrevented) release();
      else if (repeated) setTimeout(release, 250);
    }, 0);
  },
  true,
);
window.addEventListener("pagehide", () => {
  pageHidden = true;
  void activeOverlay?.release().catch(() => undefined);
  revokeWindowOverlay();
});
window.addEventListener("pageshow", () => {
  pageHidden = false;
  syncViewSizeObserver();
});

function applyPageViewport(): void {
  if (!pageViewport) return;
  const { width, height, inset } = pageViewport;
  const style = document.documentElement.style;
  style.setProperty("--spirit-page-window-width", `${width}px`);
  style.setProperty("--spirit-page-window-height", `${height}px`);
  if (inset) {
    style.setProperty("--spirit-page-inset", inset);
    style.setProperty("--spirit-page-chrome-height", inset.split(" ")[0]!);
  } else {
    style.removeProperty("--spirit-page-inset");
    style.removeProperty("--spirit-page-chrome-height");
  }
}

function applyContext(context: ExtensionPageContext): void {
  currentContext = context;
  document.documentElement.lang = context.locale;
  document.documentElement.dir = resolveDocumentDirection(context.locale, context.dir);
  document.documentElement.className = resolveExtensionHtmlClassName(
    context.theme.htmlClassName,
    context.theme.useTranslucency,
  );
  document.documentElement.setAttribute("style", context.theme.htmlStyle);
  applyPageViewport();
  let style = document.getElementById("spirit-extension-host-theme");
  if (!style) {
    style = document.createElement("style");
    style.id = "spirit-extension-host-theme";
    document.head.appendChild(style);
  }
  style.textContent = context.theme.cssText + (surface === "page" ? sidebarPageStyles : "");
  resolveReady?.(context);
  for (const listener of contextListeners) {
    listener(context);
  }
  ensureBackdropDetection();
}

type PendingRequest = {
  method: string;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
};

const pendingRequests = new Map<string, PendingRequest>();
const eventListeners = new Set<(event: { event: string; params?: unknown }) => void>();

window.addEventListener("message", (event) => {
  if (event.source !== parent) {
    return;
  }
  const data = event.data as Record<string, unknown> & { type?: string };
  if (
    data.extensionId !== identity.extensionId ||
    data.contributionId !== identity.contributionId ||
    data.instanceId !== identity.instanceId ||
    data.channelId !== identity.channelId
  ) {
    return;
  }
  if (data.type === "spirit-extension-window-overlay-revoked") {
    if (activeOverlay && activeOverlay.id === data.id) revokeWindowOverlay();
    return;
  }
  if (surface === "page" && data.type === "spirit-extension-page-viewport") {
    if (typeof data.width !== "number" || typeof data.height !== "number") return;
    pageViewport = {
      width: data.width,
      height: data.height,
      inset: typeof data.inset === "string" ? data.inset : undefined,
    };
    applyPageViewport();
    return;
  }
  if (data.type === "spirit-extension-page-context") {
    applyContext(data as ExtensionPageContext);
    return;
  }
  if (data.type === "spirit-extension-page-result") {
    const requestId = String(data.requestId ?? "");
    // Track every host grant, even for direct bridge requests, so Escape and
    // page teardown always operate on the actual owner.
    const result =
      !closed &&
      data.ok === true &&
      data.method === "host.requestWindowOverlay" &&
      typeof data.result === "string"
        ? acceptWindowOverlay(data.result)
        : data.result;
    const pending = pendingRequests.get(requestId);
    if (!pending) return;
    pendingRequests.delete(requestId);
    if (data.ok === true) {
      pending.resolve(result);
    } else {
      pending.reject(new Error(String(data.error ?? "Extension page request failed.")));
    }
    return;
  }
  if (data.type === "spirit-extension-page-event") {
    for (const listener of eventListeners) {
      listener({ event: String(data.event ?? ""), params: data.params });
    }
    return;
  }
  if (data.type === "spirit-extension-page-closed") {
    closed = true;
    revokeWindowOverlay();
    stopBackdropDetection();
    const error = new Error("The extension page was closed.");
    for (const pending of pendingRequests.values()) {
      // Closing the page already returns the window to the host.
      if (pending.method === "host.releaseWindowOverlay") pending.resolve(undefined);
      else pending.reject(error);
    }
    pendingRequests.clear();
    for (const pending of nativePending.values()) {
      pending.reject(error);
    }
    nativePending.clear();
    nativeProxies.clear();
    nativeListeners.clear();
    nativeNewWindowListeners.clear();
    nativeDevToolsToggleListeners.clear();
  }
});

const page = {
  ready,
  async requestWindowOverlay() {
    if (closed || activeOverlay) return null;
    return page.request("host.requestWindowOverlay");
  },
  mounted(): void {
    if (closed || mounted) return;
    mounted = true;
    post("spirit-extension-page-ready");
    if (surface === "view") {
      viewSizeObserver = new ResizeObserver(reportViewSize);
      syncViewSizeObserver();
      reportViewSize();
    }
    ensureBackdropDetection();
  },
  fail(error: unknown): void {
    post("spirit-extension-page-error", {
      error: error instanceof Error ? error.message : String(error),
    });
  },
  async openExtensionDetails(): Promise<void> {
    await page.request("host.openExtensionDetails");
  },
  async addAttachment(attachment: unknown): Promise<void> {
    if (surface !== "tab") throw new Error("Composer attachments require a live tab.");
    await page.request("host.composer.attach", attachment);
  },
  async openExternal(url: string): Promise<void> {
    await page.request("host.openExternal", { url });
  },
  request(method: string, params?: unknown): Promise<unknown> {
    if (closed) return Promise.reject(new Error("The extension page was closed."));
    const requestId =
      typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `page-request-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const promise = new Promise<unknown>((resolve, reject) => {
      pendingRequests.set(requestId, { method, resolve, reject });
    });
    post("spirit-extension-page-request", { requestId, method, params });
    return promise;
  },
  onEvent(listener: (event: { event: string; params?: unknown }) => void): () => void {
    eventListeners.add(listener);
    return () => eventListeners.delete(listener);
  },
  setChrome(patch: { title?: string; icon?: unknown; dirty?: boolean; params?: unknown }): void {
    post("spirit-extension-tab-chrome", { patch });
  },
  onContextChange(listener: (context: ExtensionPageContext) => void): () => void {
    contextListeners.add(listener);
    if (currentContext) {
      listener(currentContext);
    }
    return () => contextListeners.delete(listener);
  },
};

type NativeRequest = {
  resolve: (value: any) => void;
  reject: (error: Error) => void;
};
type NativeCaptureRect = { x: number; y: number; width: number; height: number };
type NativeProxy = {
  viewId: string;
  navigate: (url: string) => Promise<unknown>;
  goBack: () => Promise<unknown>;
  goForward: () => Promise<unknown>;
  reload: () => Promise<unknown>;
  getState: () => Promise<unknown>;
  capture: (rect?: NativeCaptureRect) => Promise<string>;
  executeScript: (code: string) => Promise<unknown>;
  insertCss: (css: string) => Promise<string>;
  removeCss: (cssKey: string) => Promise<void>;
  openDevTools: (region: Element) => Promise<void>;
  closeDevTools: () => Promise<void>;
  setInteractive: (interactive: boolean) => void;
  destroy: () => Promise<void>;
  onEvent: (listener: (state: unknown) => void) => () => void;
  onNewWindow: (listener: (url: string) => void) => () => void;
  onDevToolsToggle: (listener: () => void) => () => void;
};

const nativePending = new Map<string, NativeRequest>();
const nativeProxies = new Map<string, NativeProxy>();
const nativeListeners = new Map<string, Set<(state: unknown) => void>>();
const nativeNewWindowListeners = new Map<string, Set<(url: string) => void>>();
const nativeDevToolsToggleListeners = new Map<string, Set<() => void>>();

function nativeRequest(operation: string, payload: Record<string, unknown>): Promise<any> {
  const requestId =
    typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `native-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const promise = new Promise((resolve, reject) => {
    nativePending.set(requestId, { resolve, reject });
  });
  post("spirit-extension-web-view-request", { requestId, operation, ...payload });
  return promise;
}

function localRect(element: Element): Record<string, number> {
  const rect = element.getBoundingClientRect();
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
}

function createNativeWebView(
  element: Element,
  options: {
    url?: string;
    partition?: string;
    navigationPolicy?: "in-place" | "same-origin";
  } = {},
): Promise<NativeProxy> {
  return nativeRequest("create", {
    localRect: localRect(element),
    visible: element.getClientRects().length > 0,
    url: options.url ?? "about:blank",
    ...(options.partition === undefined ? {} : { partition: options.partition }),
    ...(options.navigationPolicy === undefined
      ? {}
      : { navigationPolicy: options.navigationPolicy }),
  }).then(({ viewId }) => {
    const listeners = new Set<(state: unknown) => void>();
    const newWindowListeners = new Set<(url: string) => void>();
    const devToolsToggleListeners = new Set<() => void>();
    nativeListeners.set(viewId, listeners);
    nativeNewWindowListeners.set(viewId, newWindowListeners);
    nativeDevToolsToggleListeners.set(viewId, devToolsToggleListeners);
    let destroyed = false;
    let interactive = true;
    let devToolsGeneration = 0;
    let cleanupDevToolsObserver: (() => void) | undefined;
    let sendDevToolsBounds: (() => void) | undefined;

    const sendBounds = () => {
      if (!destroyed) {
        void nativeRequest("bounds", {
          viewId,
          localRect: localRect(element),
          visible: element.getClientRects().length > 0,
          interactive,
        }).catch(() => undefined);
      }
    };
    const observer = new ResizeObserver(sendBounds);
    observer.observe(element);
    window.addEventListener("resize", sendBounds);
    window.addEventListener("scroll", sendBounds, true);
    const cleanup = () => {
      if (destroyed) {
        return;
      }
      destroyed = true;
      cleanupDevToolsObserver?.();
      cleanupDevToolsObserver = undefined;
      sendDevToolsBounds = undefined;
      observer.disconnect();
      window.removeEventListener("resize", sendBounds);
      window.removeEventListener("scroll", sendBounds, true);
      nativeProxies.delete(viewId);
      nativeListeners.delete(viewId);
      nativeNewWindowListeners.delete(viewId);
      nativeDevToolsToggleListeners.delete(viewId);
    };
    const proxy: NativeProxy = {
      viewId,
      navigate: (url) => nativeRequest("navigate", { viewId, url }),
      goBack: () => nativeRequest("goBack", { viewId }),
      goForward: () => nativeRequest("goForward", { viewId }),
      reload: () => nativeRequest("reload", { viewId }),
      getState: () => nativeRequest("getState", { viewId }),
      capture: (rect) => nativeRequest("capture", rect ? { viewId, rect } : { viewId }),
      executeScript: (code) => nativeRequest("executeScript", { viewId, code }),
      insertCss: (css) => nativeRequest("insertCss", { viewId, css }),
      removeCss: (cssKey) => nativeRequest("removeCss", { viewId, cssKey }),
      openDevTools: async (region: Element) => {
        const generation = ++devToolsGeneration;
        cleanupDevToolsObserver?.();
        const send = () => {
          if (!destroyed && generation === devToolsGeneration) {
            void nativeRequest("devtoolsBounds", {
              viewId,
              localRect: localRect(region),
              visible: region.getClientRects().length > 0,
              interactive,
            }).catch(() => undefined);
          }
        };
        sendDevToolsBounds = send;
        const devToolsObserver = new ResizeObserver(send);
        devToolsObserver.observe(region);
        window.addEventListener("resize", send);
        window.addEventListener("scroll", send, true);
        cleanupDevToolsObserver = () => {
          devToolsObserver.disconnect();
          window.removeEventListener("resize", send);
          window.removeEventListener("scroll", send, true);
        };
        try {
          await nativeRequest("openDevTools", {
            viewId,
            localRect: localRect(region),
            visible: region.getClientRects().length > 0,
            interactive,
          });
          if (destroyed || generation !== devToolsGeneration) {
            cleanupDevToolsObserver?.();
            cleanupDevToolsObserver = undefined;
            sendDevToolsBounds = undefined;
            if (!destroyed) {
              void nativeRequest("closeDevTools", { viewId }).catch(() => undefined);
            }
            return;
          }
          send();
        } catch (error) {
          if (generation === devToolsGeneration) {
            cleanupDevToolsObserver?.();
            cleanupDevToolsObserver = undefined;
            sendDevToolsBounds = undefined;
          }
          throw error;
        }
      },
      closeDevTools: async () => {
        devToolsGeneration += 1;
        cleanupDevToolsObserver?.();
        cleanupDevToolsObserver = undefined;
        sendDevToolsBounds = undefined;
        await nativeRequest("closeDevTools", { viewId });
      },
      setInteractive: (nextInteractive: boolean) => {
        interactive = nextInteractive;
        sendBounds();
        sendDevToolsBounds?.();
      },
      destroy: async () => {
        try {
          await nativeRequest("destroy", { viewId });
        } finally {
          cleanup();
        }
      },
      onEvent: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      onNewWindow: (listener) => {
        newWindowListeners.add(listener);
        return () => newWindowListeners.delete(listener);
      },
      onDevToolsToggle: (listener) => {
        devToolsToggleListeners.add(listener);
        return () => devToolsToggleListeners.delete(listener);
      },
    };
    nativeProxies.set(viewId, proxy);
    sendBounds();
    return proxy;
  });
}

window.addEventListener("message", (event) => {
  if (event.source !== parent) {
    return;
  }
  const data = event.data as Record<string, unknown> & { type?: string };
  if (
    data.extensionId !== identity.extensionId ||
    data.contributionId !== identity.contributionId ||
    data.instanceId !== identity.instanceId ||
    data.channelId !== identity.channelId
  ) {
    return;
  }
  if (data.type === "spirit-extension-web-view-result") {
    const requestId = String(data.requestId ?? "");
    const pending = nativePending.get(requestId);
    if (!pending) {
      return;
    }
    nativePending.delete(requestId);
    if (data.ok === true) {
      pending.resolve(data.result);
    } else {
      pending.reject(new Error(String(data.error ?? "Native WebView request failed.")));
    }
    return;
  }
  if (data.type === "spirit-extension-web-view-event") {
    if (data.kind === "new-window") {
      const listeners = nativeNewWindowListeners.get(String(data.viewId ?? ""));
      const url = typeof data.url === "string" ? data.url : "";
      if (listeners && url) {
        for (const listener of listeners) {
          listener(url);
        }
      }
      return;
    }
    if (data.kind === "devtools-toggle") {
      const listeners = nativeDevToolsToggleListeners.get(String(data.viewId ?? ""));
      if (listeners) {
        for (const listener of listeners) {
          listener();
        }
      }
      return;
    }
    const state = data.state as { viewId?: string };
    const listeners = nativeListeners.get(String(state?.viewId ?? ""));
    if (listeners) {
      for (const listener of listeners) {
        listener(state);
      }
    }
  }
});

const webViews = { create: createNativeWebView };
const view = {
  ...page,
  close: (result?: unknown) => post("spirit-extension-page-close", { result }),
};
const sidebarPage = {
  ...page,
  async navigate(route: string, options?: { replace?: boolean }): Promise<void> {
    await page.request("host.navigate", { route, replace: options?.replace === true });
  },
  async forgetRoute(route: string): Promise<void> {
    await page.request("host.forgetRoute", { route });
  },
  async newThread(composerSeed: string): Promise<void> {
    await page.request("host.newThread", { composerSeed });
  },
  async openSession(sessionId: string): Promise<void> {
    await page.request("host.openSession", { sessionId });
  },
  async addWorkspace(): Promise<void> {
    await page.request("host.addWorkspace");
  },
  async openExtensionDetails(extensionId?: string): Promise<void> {
    await page.request("host.openExtensionDetails", { extensionId });
  },
};
function sidebarShortcut(event: KeyboardEvent, nativeMenu: boolean): string | number | undefined {
  const target = event.target instanceof Element ? event.target : null;
  if (target?.closest(".monaco-editor,.xterm")) return;
  const key = event.key.toLowerCase();
  if (key === "p") return event.shiftKey ? "action-picker" : "file-picker";
  if (!nativeMenu) {
    if (key === "=" || key === "+") return "zoom-in";
    if (key === "-" || key === "_") return "zoom-out";
    if (key === "0") return "zoom-reset";
  }
  if (event.shiftKey) return;
  if (key === "b") return "toggle-sidebar";
  if (event.code === "BracketLeft") return "back";
  if (event.code === "BracketRight") return "forward";
  const digit = /^Digit([1-9])$/.exec(event.code);
  if (digit) return Number(digit[1]);
  if (
    nativeMenu ||
    target?.closest("input,textarea,select,[contenteditable]:not([contenteditable=false])")
  )
    return;
  if (key === "n") return "new-session";
  if (key === "," || key === "，") return "open-settings";
}

function connectSidebarPage(): void {
  const { port1, port2 } = new MessageChannel();
  const forward = port1.postMessage.bind(port1);
  let shortcuts: { useMetaKey: boolean; nativeMenu: boolean } | undefined;
  port1.onmessage = ({ data }) => {
    shortcuts = data;
  };
  parent.postMessage({ type: "spirit-extension-page-ready-request", ...identity }, "*", [port2]);
  window.addEventListener("pagehide", () => port1.close(), { once: true });

  window.addEventListener("keydown", (event) => {
    if (
      !shortcuts ||
      !mounted ||
      closed ||
      activeOverlay ||
      !event.isTrusted ||
      event.defaultPrevented ||
      event.repeat ||
      event.isComposing ||
      event.keyCode === 229 ||
      event.altKey ||
      (shortcuts.useMetaKey ? !event.metaKey || event.ctrlKey : !event.ctrlKey || event.metaKey) ||
      document.querySelector(
        'dialog[open],[role="dialog"][data-state="open"],[role="alertdialog"][data-state="open"]',
      )
    )
      return;
    const action = sidebarShortcut(event, shortcuts.nativeMenu);
    if (action === undefined) return;
    event.preventDefault();
    forward(action);
  });
}
Object.assign(window, {
  spirit: {
    page: surface === "page" ? sidebarPage : page,
    ...(surface === "tab" ? { tab: page, webViews } : surface === "view" ? { view } : {}),
  },
});
// Automatic failures cover bootstrap only; mounted pages can still explicitly report a fatal failure.
window.addEventListener(
  "error",
  (event) => {
    if (mounted || closed) return;
    const target = event.target;
    const resource = target as Element | null;
    const bootstrapAsset =
      resource?.tagName === "SCRIPT" ||
      (resource?.tagName === "LINK" && (resource as HTMLLinkElement).rel === "stylesheet");
    if (target === window || bootstrapAsset)
      page.fail(event.message || "Extension page resource failed to load.");
  },
  true,
);
window.addEventListener("unhandledrejection", (event) => {
  if (!mounted && !closed) page.fail(event.reason);
});
void ready();
