/**
 * Runtime detection for Desktop native window translucency (macOS Vibrancy / Windows Mica)
 * underneath translucent gray text elements.
 *
 * In Electron with a transparent web root (`html.spirit-desktop-native.spirit-desktop-translucency`),
 * Chromium composites CSS `mix-blend-mode: plus-lighter` before the OS material layer. Over a
 * semi-transparent tint like `bg-background/45` or `bg-background/70`, additive alpha clamping
 * (`min(1, alpha_s + alpha_d)`) locks translucent white text to opaque gray (#999999) and blocks
 * native vibrancy from bleeding through. This module classifies each candidate text element by
 * walking its backdrop chain and sets `data-spirit-native-translucent-backdrop` to `"true"` when
 * no opaque in-page backdrop separates it from the OS material, or `"false"` when it sits inside
 * an opaque surface (dialog, solid composer, opaque card, gradient card, or opaque main canvas).
 */

export const NATIVE_TRANSLUCENT_BACKDROP_ATTR = "data-spirit-native-translucent-backdrop";
export const DESKTOP_NATIVE_CLASS = "spirit-desktop-native";
export const DESKTOP_TRANSLUCENCY_CLASS = "spirit-desktop-translucency";

export const TRANSLUCENT_TEXT_BLEND_SELECTOR = [
  ".text-muted-foreground",
  ".text-foreground-subtle",
  ".text-chrome-secondary-label",
  ".text-site-muted",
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

const OPAQUE_ALPHA_THRESHOLD = 0.999;

const DARK_APPEARANCE_SELECTOR = '.dark, [data-spirit-appearance="dark"]';
const NO_PLUS_LIGHTER_ATTR = "data-spirit-no-plus-lighter";

const TRANSLUCENT_TEXT_CLASS_RE =
  /(?:^|[\t\n\f\r ])(?:text-muted-foreground|text-foreground-subtle|text-chrome-secondary-label|text-site-muted|text-translucent-blend|placeholder:text-foreground-subtle|placeholder:text-muted-foreground)(?=$|[\t\n\f\r ])|(?:^| )(?:dark:)?(?:text-muted-foreground|text-foreground-subtle|text-chrome-secondary-label)\//;

const EXCLUDED_BG_SURFACE_CLASS_RE =
  /(?:^|[\t\n\f\r ])bg-(?:background|card|popover|muted|secondary|accent|chrome-background|composer-surface)(?=$|[\t\n\f\r ])|(?:^| )bg-(?:background|card|popover|muted|secondary|accent|chrome-background|composer-surface)\//;

const FUNCTIONAL_COLOR_PATTERN = /^(rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(([\s\S]*)\)$/i;
const CSS_NUMBER_PATTERN = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
const CSS_COLOR_COMPONENT_PATTERN =
  /^(?:none|[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?(?:%|deg|rad|grad|turn)?)$/i;
const CSS_COLOR_SPACE_PATTERN = /^(?:[a-z][a-z0-9-]*|--[a-z0-9_-]+)$/i;
const ZERO_SIZE_AXIS_PATTERN =
  /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)(?:%|px|em|rem|vw|vh|vmin|vmax|ch|ex|cm|mm|in|pt|pc)?$/i;
const GRADIENT_LAYER_PATTERN = /^(?:repeating-)?(?:linear|radial|conic)-gradient\(([\s\S]*)\)$/i;
const GRADIENT_COLOR_TOKEN_PATTERN =
  /(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^)]*\)|#[0-9a-f]{3,8}\b/gi;
const UNRESOLVABLE_GRADIENT_COLOR_PATTERN = /\b(?:transparent|currentcolor)\b|(?:color-mix|var)\(/i;
const RELEVANT_STYLE_PROPERTY_PATTERN =
  /^(?:all$|(?:-webkit-)?background(?:$|-)|--(?!skeleton-shimmer(?:$|-)))/i;

function parseAlphaValue(raw: string): number {
  const token = raw.trim().toLowerCase();
  if (!token || token === "none") {
    return 0;
  }
  if (token.endsWith("%")) {
    const numStr = token.slice(0, -1);
    if (!CSS_NUMBER_PATTERN.test(numStr)) {
      return 0;
    }
    const pct = Number.parseFloat(numStr);
    if (!Number.isFinite(pct)) {
      return 0;
    }
    return Math.min(1, Math.max(0, pct / 100));
  }
  if (!CSS_NUMBER_PATTERN.test(token)) {
    return 0;
  }
  const num = Number.parseFloat(token);
  if (!Number.isFinite(num)) {
    return 0;
  }
  return Math.min(1, Math.max(0, num));
}

function areValidColorChannels(fnName: string, tokens: string[]): boolean {
  if (fnName === "color") {
    return (
      tokens.length >= 4 &&
      CSS_COLOR_SPACE_PATTERN.test(tokens[0]!) &&
      tokens.slice(1).every((token) => CSS_COLOR_COMPONENT_PATTERN.test(token))
    );
  }
  return tokens.length === 3 && tokens.every((token) => CSS_COLOR_COMPONENT_PATTERN.test(token));
}

/**
 * Extracts the alpha channel `[0, 1]` from a computed CSS color string.
 * Supports CSS Color 4 slash-alpha syntax (`oklab(1 0 0 / 0.45)`, `oklch(... / 70%)`,
 * `color(srgb 0 0 0 / 0.5)`), 3/4-arg `rgb()`/`rgba()`/`hsl()`/`hsla()`, hex notation,
 * and `transparent`. Unknown or unparseable values fail safe to `0` (non-opaque).
 */
export function parseCssColorAlpha(color: string | null | undefined): number {
  if (!color) {
    return 0;
  }
  const trimmed = color.trim().toLowerCase();
  if (!trimmed || trimmed === "transparent" || trimmed === "none") {
    return 0;
  }

  if (trimmed.startsWith("#")) {
    const hex = trimmed.slice(1);
    if (/^[0-9a-f]{3}$/.test(hex) || /^[0-9a-f]{6}$/.test(hex)) {
      return 1;
    }
    if (/^[0-9a-f]{4}$/.test(hex)) {
      return Number.parseInt(hex[3]! + hex[3]!, 16) / 255;
    }
    if (/^[0-9a-f]{8}$/.test(hex)) {
      return Number.parseInt(hex.slice(6, 8), 16) / 255;
    }
    return 0;
  }

  const fnMatch = FUNCTIONAL_COLOR_PATTERN.exec(trimmed);
  if (!fnMatch) {
    return 0;
  }
  const fnName = fnMatch[1]!;
  const body = fnMatch[2]!.trim();
  if (!body) {
    return 0;
  }

  if (body.includes("/")) {
    const slashParts = body.split("/");
    if (slashParts.length !== 2) {
      return 0;
    }
    const channelPart = slashParts[0]!.trim();
    if (!channelPart || channelPart.includes(",")) {
      return 0;
    }
    const channelTokens = channelPart.split(/\s+/);
    if (!areValidColorChannels(fnName, channelTokens)) {
      return 0;
    }
    return parseAlphaValue(slashParts[1]!);
  }

  if (body.includes(",")) {
    if (fnName !== "rgb" && fnName !== "rgba" && fnName !== "hsl" && fnName !== "hsla") {
      return 0;
    }
    const parts = body.split(",").map((part) => part.trim());
    if (parts.length !== 3 && parts.length !== 4) {
      return 0;
    }
    if (!areValidColorChannels(fnName, parts.slice(0, 3))) {
      return 0;
    }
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
  if (layers.length === 0) {
    return "";
  }
  return (layers[layerIndex % layers.length] ?? layers[0] ?? "").trim().toLowerCase();
}

function parseRepeatAxes(raw: string): [string, string] | null {
  if (!raw) {
    return ["repeat", "repeat"];
  }
  if (raw === "repeat-x") {
    return ["repeat", "no-repeat"];
  }
  if (raw === "repeat-y") {
    return ["no-repeat", "repeat"];
  }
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
  if (token === "auto") {
    return true;
  }
  if (token.endsWith("%")) {
    const numStr = token.slice(0, -1);
    if (!CSS_NUMBER_PATTERN.test(numStr)) {
      return false;
    }
    return Number.parseFloat(numStr) >= 100;
  }
  return false;
}

function isZeroSizeAxis(token: string): boolean {
  const match = ZERO_SIZE_AXIS_PATTERN.exec(token);
  return match !== null && Number.parseFloat(match[1]!) <= 0;
}

function isFullBoxBackgroundLayer(
  layerIndex: number,
  style?: Pick<CSSStyleDeclaration, "backgroundSize" | "backgroundRepeat">,
): boolean {
  if (!style) {
    return true;
  }
  const repeatLayers = style.backgroundRepeat ? splitTopLevelCommas(style.backgroundRepeat) : [];
  const repeatAxes = parseRepeatAxes(getLayerToken(repeatLayers, layerIndex));
  if (!repeatAxes) {
    return false;
  }

  const sizeLayers = style.backgroundSize ? splitTopLevelCommas(style.backgroundSize) : [];
  const size = getLayerToken(sizeLayers, layerIndex);
  if (!size || size === "cover") {
    return true;
  }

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

  if (isZeroSizeAxis(sizeX) || isZeroSizeAxis(sizeY)) {
    return false;
  }

  const xCovered =
    repeatAxes[0] === "repeat" || repeatAxes[0] === "round" || isFullBoxSizeAxis(sizeX);
  const yCovered =
    repeatAxes[1] === "repeat" || repeatAxes[1] === "round" || isFullBoxSizeAxis(sizeY);
  return xCovered && yCovered;
}

/**
 * Returns true when `backgroundImage` paints at least one full-box opaque CSS gradient layer
 * (e.g. a colored card gradient with all-opaque stops). Ignores `background-clip: text`
 * layers (text shimmer gradients), partial background layers, and gradients containing
 * transparent, semi-transparent, or unresolvable (`currentcolor`, `color-mix()`) stops.
 */
export function hasOpaqueCssBackgroundImage(
  backgroundImage: string | null | undefined,
  style?: Pick<CSSStyleDeclaration, "backgroundClip" | "backgroundSize" | "backgroundRepeat"> & {
    webkitBackgroundClip?: string;
  },
): boolean {
  if (!backgroundImage || backgroundImage === "none") {
    return false;
  }
  const clipLayers = style?.backgroundClip ? splitTopLevelCommas(style.backgroundClip) : [];
  const webkitClipLayers = style?.webkitBackgroundClip
    ? splitTopLevelCommas(style.webkitBackgroundClip)
    : [];

  const layers = splitTopLevelCommas(backgroundImage);
  for (let i = 0; i < layers.length; i += 1) {
    if (getLayerToken(clipLayers, i) === "text" || getLayerToken(webkitClipLayers, i) === "text") {
      continue;
    }
    const layer = layers[i]!;
    const gradMatch = GRADIENT_LAYER_PATTERN.exec(layer);
    if (!gradMatch) {
      continue;
    }
    if (!isFullBoxBackgroundLayer(i, style)) {
      continue;
    }
    const args = gradMatch[1]!;
    if (UNRESOLVABLE_GRADIENT_COLOR_PATTERN.test(args)) {
      continue;
    }
    const colorTokens = args.match(GRADIENT_COLOR_TOKEN_PATTERN);
    if (!colorTokens || colorTokens.length < 2) {
      continue;
    }
    if (colorTokens.every((token) => parseCssColorAlpha(token) >= OPAQUE_ALPHA_THRESHOLD)) {
      return true;
    }
  }
  return false;
}

export type ComputedBackdropStyle = Pick<
  CSSStyleDeclaration,
  "backgroundColor" | "backgroundImage" | "backgroundClip" | "backgroundSize" | "backgroundRepeat"
> & {
  webkitBackgroundClip?: string;
};

/**
 * Returns true when an element's own painted background completely occludes any layer behind it.
 */
export function hasOpaqueCssBackdrop(style: ComputedBackdropStyle): boolean {
  if (parseCssColorAlpha(style.backgroundColor) >= OPAQUE_ALPHA_THRESHOLD) {
    return true;
  }
  return hasOpaqueCssBackgroundImage(style.backgroundImage, style);
}

/**
 * True only when the document is running inside the Desktop native shell with system
 * window-level translucency (macOS Vibrancy / Windows Mica) enabled.
 */
export function isNativeTranslucencyActive(
  doc: Document | null | undefined = globalThis.document,
): boolean {
  const root = doc?.documentElement;
  if (!root) {
    return false;
  }
  return (
    root.classList.contains(DESKTOP_NATIVE_CLASS) &&
    root.classList.contains(DESKTOP_TRANSLUCENCY_CLASS)
  );
}

function isDocumentNode(node: Node | null | undefined): node is Document {
  return node?.nodeType === 9;
}

function isElementNode(node: Node | null | undefined): node is Element {
  return node?.nodeType === 1;
}

function hasDarkAppearance(doc: Document): boolean {
  const root = doc.documentElement;
  if (!root) {
    return false;
  }
  if (root.matches(DARK_APPEARANCE_SELECTOR)) {
    return true;
  }
  return root.querySelector(DARK_APPEARANCE_SELECTOR) !== null;
}

function elementHasDarkAppearance(element: Element): boolean {
  return (
    element.matches(DARK_APPEARANCE_SELECTOR) ||
    element.querySelector(DARK_APPEARANCE_SELECTOR) !== null
  );
}

function parentElementCrossingShadow(node: Element): Element | null {
  if (node.parentElement) {
    return node.parentElement;
  }
  const root = node.getRootNode?.();
  if (root && root.nodeType === 11 && "host" in root) {
    const host = (root as ShadowRoot).host;
    return isElementNode(host) ? host : null;
  }
  return null;
}

function isPlaceholderFormControl(element: Element): boolean {
  const tag = element.tagName;
  return tag === "INPUT" || tag === "TEXTAREA";
}

function isNonVisualSubtreeTag(tagName: string): boolean {
  return (
    tagName === "HEAD" ||
    tagName === "SCRIPT" ||
    tagName === "STYLE" ||
    tagName === "NOSCRIPT" ||
    tagName === "TEMPLATE"
  );
}

function isTranslucentTextCandidate(element: Element): boolean {
  if (element.getAttribute("data-spirit-translucent-text") === "true") {
    return true;
  }
  const cls = element.getAttribute("class");
  if (!cls || !cls.includes("text-")) {
    return false;
  }
  return TRANSLUCENT_TEXT_CLASS_RE.test(cls);
}

function isExcludedBgSurface(element: Element): boolean {
  const cls = element.getAttribute("class");
  if (!cls || !cls.includes("bg-")) {
    return false;
  }
  return EXCLUDED_BG_SURFACE_CLASS_RE.test(cls);
}

function isInsideNoPlusLighterSubtree(element: Element): boolean {
  let current: Element | null = element;
  while (current) {
    if (current.hasAttribute(NO_PLUS_LIGHTER_ATTR)) {
      return true;
    }
    current = current.parentElement;
  }
  return false;
}

function checkElementOpaqueCached(
  element: Element,
  win: Window,
  cache?: WeakMap<Element, boolean>,
): boolean {
  if (cache?.has(element)) {
    return cache.get(element)!;
  }
  const opaque = hasOpaqueCssBackdrop(win.getComputedStyle(element));
  cache?.set(element, opaque);
  return opaque;
}

function checkElementOpaqueWithAncestorCache(
  element: Element,
  win: Window,
  frameCache: WeakMap<Element, boolean>,
  ancestorCache?: WeakMap<Element, boolean>,
): boolean {
  if (frameCache.has(element)) {
    return frameCache.get(element)!;
  }
  if (ancestorCache?.has(element)) {
    const cached = ancestorCache.get(element)!;
    frameCache.set(element, cached);
    return cached;
  }
  const opaque = hasOpaqueCssBackdrop(win.getComputedStyle(element));
  frameCache.set(element, opaque);
  ancestorCache?.set(element, opaque);
  return opaque;
}

/**
 * Detects whether `element` currently sits over Desktop native system translucency rather than
 * an opaque in-page painted backdrop.
 *
 * Returns `false` immediately on Web Host, Site, or Desktop with translucency off.
 * When Desktop native translucency is active, walks the ancestor chain until an opaque painted
 * backdrop is found (`false`) or the transparent document root is reached (`true`).
 */
export function hasNativeTranslucentBackdrop(
  element: Element,
  win: Window | null = element.ownerDocument?.defaultView ?? globalThis.window ?? null,
  opaqueCache?: WeakMap<Element, boolean>,
): boolean {
  const doc = element.ownerDocument;
  if (!win || !isNativeTranslucencyActive(doc)) {
    return false;
  }

  // For `<input>` / `<textarea>`, the control's own background paints directly behind its
  // `::placeholder` pseudo-element, so include the control itself in the backdrop check.
  let current: Element | null = isPlaceholderFormControl(element)
    ? element
    : parentElementCrossingShadow(element);

  while (current) {
    if (checkElementOpaqueCached(current, win, opaqueCache)) {
      return false;
    }
    current = parentElementCrossingShadow(current);
  }
  return true;
}

function clearBackdropAttributes(root: Document | Element): void {
  if (isElementNode(root)) {
    if (root.hasAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)) {
      root.removeAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR);
    }
    if (root.childElementCount === 0) {
      return;
    }
  }
  const marked = root.querySelectorAll(`[${NATIVE_TRANSLUCENT_BACKDROP_ATTR}]`);
  for (const el of marked) {
    el.removeAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR);
  }
}

function syncSubtree(
  root: Document | Element,
  win: Window,
  frameOpaqueCache: WeakMap<Element, boolean>,
  ancestorOpaqueCache?: WeakMap<Element, boolean>,
): void {
  if (isElementNode(root) && isInsideNoPlusLighterSubtree(root)) {
    clearBackdropAttributes(root);
    return;
  }

  const startNode: Element | null = isDocumentNode(root) ? root.documentElement : root;
  if (!startNode) {
    return;
  }

  const stopAncestor: Element | null = isElementNode(root)
    ? parentElementCrossingShadow(root)
    : null;
  let aboveRootOpaque: boolean | null = null;

  const isAboveRootOpaque = (): boolean => {
    if (aboveRootOpaque !== null) {
      return aboveRootOpaque;
    }
    let current = stopAncestor;
    while (current) {
      if (
        checkElementOpaqueWithAncestorCache(current, win, frameOpaqueCache, ancestorOpaqueCache)
      ) {
        aboveRootOpaque = true;
        return true;
      }
      current = parentElementCrossingShadow(current);
    }
    aboveRootOpaque = false;
    return false;
  };

  // Nodes inside the dirty root are always computed fresh in `frameOpaqueCache` (and mirrored
  // to `ancestorOpaqueCache` for subsequent frames) so moved or mutated nodes never read stale data.
  const checkSubtreeElementOpaque = (el: Element): boolean => {
    if (frameOpaqueCache.has(el)) {
      return frameOpaqueCache.get(el)!;
    }
    const opaque = hasOpaqueCssBackdrop(win.getComputedStyle(el));
    frameOpaqueCache.set(el, opaque);
    ancestorOpaqueCache?.set(el, opaque);
    return opaque;
  };

  const hasTranslucentBackdrop = (el: Element): boolean => {
    if (isPlaceholderFormControl(el) && checkSubtreeElementOpaque(el)) {
      return false;
    }
    if (el === startNode) {
      return !isAboveRootOpaque();
    }
    let current = parentElementCrossingShadow(el);
    while (current && current !== stopAncestor) {
      if (checkSubtreeElementOpaque(current)) {
        return false;
      }
      current = parentElementCrossingShadow(current);
    }
    return !isAboveRootOpaque();
  };

  const stack: Element[] = [startNode];
  while (stack.length > 0) {
    const el = stack.pop()!;
    if (el.hasAttribute(NO_PLUS_LIGHTER_ATTR)) {
      clearBackdropAttributes(el);
      continue;
    }
    const tagName = el.tagName;
    if (isNonVisualSubtreeTag(tagName)) {
      continue;
    }

    let classified = false;
    if (
      tagName !== "ASIDE" &&
      isTranslucentTextCandidate(el) &&
      (isPlaceholderFormControl(el) || (!isExcludedBgSurface(el) && !checkSubtreeElementOpaque(el)))
    ) {
      classified = true;
      const next = hasTranslucentBackdrop(el) ? "true" : "false";
      if (el.getAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR) !== next) {
        el.setAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR, next);
      }
    }
    if (!classified && el.hasAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)) {
      el.removeAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR);
    }

    let child = el.firstElementChild;
    while (child) {
      stack.push(child);
      child = child.nextElementSibling;
    }
  }
}

/**
 * Synchronously classifies all light-DOM translucent-text elements under `root` with
 * `data-spirit-native-translucent-backdrop="true"|"false"` when Desktop native translucency
 * and a dark appearance surface are active, or removes stale classification attributes when
 * inactive or in pure Light Mode.
 *
 * Operates on light DOM without descending into open shadow roots or `data-spirit-no-plus-lighter`
 * subtrees (callers inside shadow trees can classify individual elements via
 * `hasNativeTranslucentBackdrop`).
 */
export function syncNativeTranslucentBackdrop(
  root: Document | Element = document,
  win: Window | null = (isDocumentNode(root)
    ? root.defaultView
    : root.ownerDocument?.defaultView) ??
    globalThis.window ??
    null,
): void {
  const doc = isDocumentNode(root) ? root : root.ownerDocument;
  if (!doc || !win) {
    return;
  }
  if (!isNativeTranslucencyActive(doc) || !hasDarkAppearance(doc)) {
    clearBackdropAttributes(root);
    return;
  }
  syncSubtree(root, win, new WeakMap<Element, boolean>());
}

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
const MAX_DIRTY_SUBTREE_ROOTS = 256;

function extractRelevantStyleSignature(styleText: string | null | undefined): string {
  if (!styleText) {
    return "";
  }
  const entries: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;

  const pushDeclaration = (raw: string) => {
    const colon = raw.indexOf(":");
    if (colon === -1) {
      return;
    }
    const prop = raw.slice(0, colon).trim().toLowerCase();
    if (!RELEVANT_STYLE_PROPERTY_PATTERN.test(prop)) {
      return;
    }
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
  if (!isElementNode(target)) {
    return false;
  }
  if (
    target.hasAttribute("data-scroll-hover-keepalive") ||
    target.getAttribute("data-slot") === "skeleton"
  ) {
    return false;
  }
  return (
    extractRelevantStyleSignature(record.oldValue) !==
    extractRelevantStyleSignature(target.getAttribute("style"))
  );
}

function doesLightModeMutationIntroduceDark(record: MutationRecord): boolean {
  if (record.type === "childList") {
    for (let i = 0; i < record.addedNodes.length; i += 1) {
      const node = record.addedNodes[i];
      if (isElementNode(node) && elementHasDarkAppearance(node)) {
        return true;
      }
    }
    return false;
  }
  if (record.type === "attributes") {
    return isElementNode(record.target) && record.target.matches(DARK_APPEARANCE_SELECTOR);
  }
  return false;
}

/**
 * Watches a Desktop document for translucency toggles, theme changes, and DOM updates so each
 * translucent gray text element continuously reflects whether its backdrop is system-translucent.
 * Does zero body-subtree observation whenever native translucency is off, and skips scans in
 * Light Mode unless a dark root or dark island is present.
 */
export function observeNativeTranslucentBackdrop(doc: Document = document): () => void {
  const win = doc.defaultView;
  if (!win || !doc.documentElement) {
    return () => {};
  }

  const Observer = win.MutationObserver ?? MutationObserver;

  let disposed = false;
  let rafId: number | null = null;
  let bodyObserver: MutationObserver | null = null;
  let bodyObserverMode: "none" | "light" | "dark" = "none";
  let waitingForBody = false;
  let reducedTransparencyQuery: MediaQueryList | null = null;
  let fullSyncPending = false;
  const dirtyRoots = new Set<Element>();
  let observerOpaqueCache = new WeakMap<Element, boolean>();

  const invalidateOpaqueCache = () => {
    observerOpaqueCache = new WeakMap<Element, boolean>();
  };

  const resetPendingSync = () => {
    fullSyncPending = false;
    dirtyRoots.clear();
  };

  const cancelPendingSync = () => {
    if (rafId !== null) {
      win.cancelAnimationFrame(rafId);
      rafId = null;
    }
    resetPendingSync();
  };

  const stopBodyObserver = () => {
    bodyObserver?.disconnect();
    bodyObserver = null;
    bodyObserverMode = "none";
  };

  const onDomContentLoaded = () => {
    waitingForBody = false;
    syncObservationState();
  };

  const attachDomContentLoaded = () => {
    if (!waitingForBody) {
      waitingForBody = true;
      doc.addEventListener("DOMContentLoaded", onDomContentLoaded, { once: true });
    }
  };

  const detachDomContentLoaded = () => {
    if (waitingForBody) {
      waitingForBody = false;
      doc.removeEventListener("DOMContentLoaded", onDomContentLoaded);
    }
  };

  const runSync = () => {
    rafId = null;
    if (disposed) {
      return;
    }
    if (!isNativeTranslucencyActive(doc) || !hasDarkAppearance(doc)) {
      resetPendingSync();
      invalidateOpaqueCache();
      syncObservationState();
      return;
    }

    const runFull = fullSyncPending || dirtyRoots.size > MAX_DIRTY_SUBTREE_ROOTS;
    fullSyncPending = false;
    if (runFull) {
      dirtyRoots.clear();
      invalidateOpaqueCache();
      syncSubtree(doc, win, new WeakMap<Element, boolean>(), observerOpaqueCache);
      return;
    }

    if (dirtyRoots.size === 0) {
      return;
    }

    // Prune disconnected roots and descendants already covered by a dirty ancestor.
    const pruned: Element[] = [];
    for (const rootEl of dirtyRoots) {
      if (!rootEl.isConnected) {
        continue;
      }
      let covered = false;
      let parent = rootEl.parentElement;
      while (parent) {
        if (dirtyRoots.has(parent)) {
          covered = true;
          break;
        }
        parent = parent.parentElement;
      }
      if (!covered) {
        pruned.push(rootEl);
      }
    }
    dirtyRoots.clear();

    if (pruned.length === 0) {
      return;
    }

    const frameOpaqueCache = new WeakMap<Element, boolean>();
    for (const rootEl of pruned) {
      syncSubtree(rootEl, win, frameOpaqueCache, observerOpaqueCache);
    }
  };

  const scheduleSync = () => {
    if (disposed || bodyObserverMode !== "dark" || rafId !== null) {
      return;
    }
    rafId = win.requestAnimationFrame(runSync);
  };

  const scheduleFullSync = () => {
    fullSyncPending = true;
    dirtyRoots.clear();
    invalidateOpaqueCache();
    scheduleSync();
  };

  const handleDarkModeMutations = (records: MutationRecord[]) => {
    const rootHasDark = doc.documentElement?.matches(DARK_APPEARANCE_SELECTOR) ?? false;
    let shouldSchedule = false;

    for (const record of records) {
      if (fullSyncPending) {
        shouldSchedule = true;
        break;
      }
      if (record.type === "childList") {
        const target = record.target;
        const targetInNoBlend = isElementNode(target) && isInsideNoPlusLighterSubtree(target);

        for (let i = 0; i < record.removedNodes.length; i += 1) {
          const removed = record.removedNodes[i];
          if (!isElementNode(removed)) {
            continue;
          }
          const tag = removed.tagName;
          const affectsStylesheet =
            tag === "STYLE" ||
            tag === "LINK" ||
            (removed.childElementCount > 0 && removed.querySelector("style, link") !== null);
          if (affectsStylesheet || (!rootHasDark && elementHasDarkAppearance(removed))) {
            fullSyncPending = true;
            dirtyRoots.clear();
            invalidateOpaqueCache();
            shouldSchedule = true;
            break;
          }
          // Re-parented elements stay connected after removal and may inherit a new backdrop scope.
          if (removed.isConnected) {
            invalidateOpaqueCache();
          }
        }
        if (fullSyncPending) {
          break;
        }

        for (let i = 0; i < record.addedNodes.length; i += 1) {
          const added = record.addedNodes[i];
          if (!isElementNode(added) || !added.isConnected) {
            continue;
          }
          const tag = added.tagName;
          if (
            tag === "STYLE" ||
            tag === "LINK" ||
            (added.childElementCount > 0 && added.querySelector("style, link") !== null)
          ) {
            fullSyncPending = true;
            dirtyRoots.clear();
            invalidateOpaqueCache();
            shouldSchedule = true;
            break;
          }
          if (observerOpaqueCache.has(added)) {
            invalidateOpaqueCache();
          }
          if (targetInNoBlend || added.hasAttribute(NO_PLUS_LIGHTER_ATTR)) {
            if (
              added.hasAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR) ||
              (added.childElementCount > 0 &&
                added.querySelector(`[${NATIVE_TRANSLUCENT_BACKDROP_ATTR}]`) !== null)
            ) {
              dirtyRoots.add(added);
              shouldSchedule = true;
            }
            continue;
          }
          if (isNonVisualSubtreeTag(tag)) {
            continue;
          }
          if (
            added.childElementCount === 0 &&
            !isTranslucentTextCandidate(added) &&
            !added.hasAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)
          ) {
            continue;
          }
          dirtyRoots.add(added);
          shouldSchedule = true;
        }
      } else if (record.type === "attributes") {
        const target = record.target;
        if (!isElementNode(target) || !target.isConnected) {
          continue;
        }
        const attr = record.attributeName;
        if (attr === "style" && !isRelevantStyleMutation(record)) {
          continue;
        }
        if (
          attr !== NO_PLUS_LIGHTER_ATTR &&
          attr !== "data-spirit-appearance" &&
          (rootHasDark || attr !== "class") &&
          isInsideNoPlusLighterSubtree(target)
        ) {
          continue;
        }
        invalidateOpaqueCache();
        if (target === doc.body) {
          fullSyncPending = true;
          dirtyRoots.clear();
          shouldSchedule = true;
          break;
        }
        dirtyRoots.add(target);
        shouldSchedule = true;
      }
    }

    if (shouldSchedule) {
      scheduleSync();
    }
  };

  const syncObservationState = (deferSync = false) => {
    if (disposed) {
      return;
    }
    const active = isNativeTranslucencyActive(doc);
    if (!active) {
      detachDomContentLoaded();
      stopBodyObserver();
      cancelPendingSync();
      invalidateOpaqueCache();
      clearBackdropAttributes(doc);
      return;
    }

    const darkActive = hasDarkAppearance(doc);
    if (!doc.body) {
      stopBodyObserver();
      attachDomContentLoaded();
      if (!darkActive) {
        cancelPendingSync();
        invalidateOpaqueCache();
        clearBackdropAttributes(doc);
      }
      return;
    }

    detachDomContentLoaded();
    const desiredMode = darkActive ? "dark" : "light";
    if (bodyObserverMode !== desiredMode) {
      stopBodyObserver();
      if (desiredMode === "light") {
        bodyObserver = new Observer((records) => {
          for (const record of records) {
            if (doesLightModeMutationIntroduceDark(record)) {
              syncObservationState(true);
              return;
            }
          }
        });
        bodyObserver.observe(doc.body, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: OBSERVED_LIGHT_BODY_ATTRIBUTES,
        });
      } else {
        bodyObserver = new Observer(handleDarkModeMutations);
        bodyObserver.observe(doc.body, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeOldValue: true,
          attributeFilter: OBSERVED_BODY_ATTRIBUTES,
        });
      }
      bodyObserverMode = desiredMode;
    }

    if (!darkActive) {
      cancelPendingSync();
      invalidateOpaqueCache();
      clearBackdropAttributes(doc);
      return;
    }

    fullSyncPending = true;
    dirtyRoots.clear();
    invalidateOpaqueCache();
    if (deferSync) {
      scheduleSync();
    } else {
      runSync();
    }
  };

  const rootObserver = new Observer(() => {
    syncObservationState();
  });
  rootObserver.observe(doc.documentElement, {
    attributes: true,
    attributeFilter: ["class", "style", "data-spirit-appearance"],
  });

  if (typeof win.matchMedia === "function") {
    reducedTransparencyQuery = win.matchMedia("(prefers-reduced-transparency: reduce)");
    reducedTransparencyQuery.addEventListener("change", scheduleFullSync);
  }

  syncObservationState();

  return () => {
    disposed = true;
    detachDomContentLoaded();
    cancelPendingSync();
    invalidateOpaqueCache();
    rootObserver.disconnect();
    stopBodyObserver();
    reducedTransparencyQuery?.removeEventListener("change", scheduleFullSync);
    clearBackdropAttributes(doc);
  };
}
