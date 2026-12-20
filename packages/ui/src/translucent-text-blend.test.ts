/** @vitest-environment jsdom */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  DESKTOP_NATIVE_CLASS,
  DESKTOP_TRANSLUCENCY_CLASS,
  NATIVE_TRANSLUCENT_BACKDROP_ATTR,
  hasNativeTranslucentBackdrop,
  hasOpaqueCssBackdrop,
  hasOpaqueCssBackgroundImage,
  isNativeTranslucencyActive,
  observeNativeTranslucentBackdrop,
  parseCssColorAlpha,
  syncNativeTranslucentBackdrop,
} from "./translucent-text-blend.js";

describe("parseCssColorAlpha", () => {
  it("parses transparent, empty, and unknown values safely as 0", () => {
    expect(parseCssColorAlpha("")).toBe(0);
    expect(parseCssColorAlpha(null)).toBe(0);
    expect(parseCssColorAlpha(undefined)).toBe(0);
    expect(parseCssColorAlpha("transparent")).toBe(0);
    expect(parseCssColorAlpha("none")).toBe(0);
    expect(parseCssColorAlpha("currentcolor")).toBe(0);
    expect(parseCssColorAlpha("rgb(not-a-color)")).toBe(0);
    expect(parseCssColorAlpha("rgb(a, b, c)")).toBe(0);
    expect(parseCssColorAlpha("rgba(0, 0, 0, bogus)")).toBe(0);
    expect(parseCssColorAlpha("oklab(0 0 0 / 0.5 / 0.5)")).toBe(0);
    expect(parseCssColorAlpha("color(not-a-color)")).toBe(0);
    expect(parseCssColorAlpha("rgb(0, 0, 0 / 0.5)")).toBe(0);
  });

  it("parses CSS Color 4 slash-alpha colors including oklab/oklch/srgb", () => {
    expect(parseCssColorAlpha("oklab(0 0 0 / 0.45)")).toBeCloseTo(0.45);
    expect(parseCssColorAlpha("oklab(1 0 0 / 0.7)")).toBeCloseTo(0.7);
    expect(parseCssColorAlpha("oklch(0.2 0 0 / 70%)")).toBeCloseTo(0.7);
    expect(parseCssColorAlpha("color(srgb 0 0 0 / 0.87)")).toBeCloseTo(0.87);
    expect(parseCssColorAlpha("rgb(0 0 0 / 0%)")).toBe(0);
    expect(parseCssColorAlpha("oklab(0 0 0 / 1)")).toBe(1);
    expect(parseCssColorAlpha("oklab(0 0 0)")).toBe(1);
    expect(parseCssColorAlpha("oklch(1 0 0)")).toBe(1);
    expect(parseCssColorAlpha("color(srgb 0 0 0)")).toBe(1);
    expect(parseCssColorAlpha("oklch(0.5 0 none / 0.5)")).toBeCloseTo(0.5);
  });

  it("parses 3- and 4-arg rgb/rgba/hsl/hsla and hex colors", () => {
    expect(parseCssColorAlpha("rgb(0, 0, 0)")).toBe(1);
    expect(parseCssColorAlpha("rgb(0, 0, 0, 0)")).toBe(0);
    expect(parseCssColorAlpha("rgb(0, 0, 0, 0.45)")).toBeCloseTo(0.45);
    expect(parseCssColorAlpha("rgb(255, 255, 255, 100%)")).toBe(1);
    expect(parseCssColorAlpha("rgba(0, 0, 0, 0)")).toBe(0);
    expect(parseCssColorAlpha("rgba(0, 0, 0, 0.45)")).toBeCloseTo(0.45);
    expect(parseCssColorAlpha("rgba(255, 255, 255, 1)")).toBe(1);
    expect(parseCssColorAlpha("hsl(210, 50%, 50%)")).toBe(1);
    expect(parseCssColorAlpha("hsl(210, 50%, 50%, 0.2)")).toBeCloseTo(0.2);
    expect(parseCssColorAlpha("hsla(210, 50%, 50%, 50%)")).toBeCloseTo(0.5);
    expect(parseCssColorAlpha("#000")).toBe(1);
    expect(parseCssColorAlpha("#090909")).toBe(1);
    expect(parseCssColorAlpha("#00000000")).toBe(0);
    expect(parseCssColorAlpha("#00000080")).toBeCloseTo(128 / 255);
    expect(parseCssColorAlpha("#000000ff")).toBe(1);
    expect(parseCssColorAlpha("#fff0")).toBe(0);
    expect(parseCssColorAlpha("#ffff")).toBe(1);
  });
});

describe("hasOpaqueCssBackgroundImage", () => {
  it("recognizes opaque full-box gradients as opaque backdrops", () => {
    expect(
      hasOpaqueCssBackgroundImage("linear-gradient(126deg, rgb(21, 41, 114), rgb(73, 127, 237))"),
    ).toBe(true);
    expect(
      hasOpaqueCssBackgroundImage("radial-gradient(circle, oklab(0.5 0.1 -0.2), oklab(0.2 0 0))"),
    ).toBe(true);
    expect(
      hasOpaqueCssBackgroundImage(
        "linear-gradient(transparent, rgba(0, 0, 0, 0.2)), linear-gradient(#1d4ed8, #e11d48)",
      ),
    ).toBe(true);
    expect(
      hasOpaqueCssBackgroundImage("linear-gradient(#111, #222)", {
        backgroundClip: "border-box",
        backgroundSize: "auto auto",
        backgroundRepeat: "no-repeat",
      }),
    ).toBe(true);
    expect(
      hasOpaqueCssBackgroundImage("linear-gradient(#111, #222)", {
        backgroundClip: "border-box",
        backgroundSize: "cover",
        backgroundRepeat: "no-repeat no-repeat",
      }),
    ).toBe(true);
    expect(
      hasOpaqueCssBackgroundImage("linear-gradient(#111, #222)", {
        backgroundClip: "border-box",
        backgroundSize: "20px 20px",
        backgroundRepeat: "repeat round",
      }),
    ).toBe(true);
    expect(
      hasOpaqueCssBackgroundImage("linear-gradient(#111, #222), linear-gradient(#333, #444)", {
        backgroundClip: "text, border-box",
        backgroundSize: "100% 100%, 100% 100%",
        backgroundRepeat: "no-repeat, no-repeat",
      }),
    ).toBe(true);
  });

  it("rejects transparent, unresolvable, text-clipped, and partial background layers", () => {
    expect(hasOpaqueCssBackgroundImage("none")).toBe(false);
    expect(
      hasOpaqueCssBackgroundImage("linear-gradient(to bottom, transparent, rgba(0, 0, 0, 0.8))"),
    ).toBe(false);
    expect(hasOpaqueCssBackgroundImage("linear-gradient(rgb(0, 0, 0), oklab(0 0 0 / 0.5))")).toBe(
      false,
    );
    expect(
      hasOpaqueCssBackgroundImage("linear-gradient(rgb(0, 0, 0), rgb(10, 10, 10), currentcolor)"),
    ).toBe(false);
    expect(
      hasOpaqueCssBackgroundImage(
        "linear-gradient(rgb(0, 0, 0), color-mix(in oklab, rgb(255, 255, 255) 20%, rgb(0, 0, 0) 0%))",
      ),
    ).toBe(false);
    expect(
      hasOpaqueCssBackgroundImage("linear-gradient(#111, #222)", {
        backgroundClip: "text",
        backgroundSize: "100% 100%",
        backgroundRepeat: "no-repeat",
      }),
    ).toBe(false);
    expect(
      hasOpaqueCssBackgroundImage("linear-gradient(#111, #222), linear-gradient(#333, #444)", {
        backgroundClip: "text, text",
        backgroundSize: "100% 100%, 100% 100%",
        backgroundRepeat: "no-repeat, no-repeat",
      }),
    ).toBe(false);
    expect(
      hasOpaqueCssBackgroundImage("radial-gradient(#fff, #000)", {
        backgroundClip: "border-box",
        backgroundSize: "55% 280%",
        backgroundRepeat: "no-repeat",
      }),
    ).toBe(false);
    expect(
      hasOpaqueCssBackgroundImage("linear-gradient(#fff, #000)", {
        backgroundClip: "border-box",
        backgroundSize: "100% 1px",
        backgroundRepeat: "repeat-x",
      }),
    ).toBe(false);
    expect(
      hasOpaqueCssBackgroundImage("linear-gradient(#fff, #000)", {
        backgroundClip: "border-box",
        backgroundSize: "1px 100%",
        backgroundRepeat: "repeat-y",
      }),
    ).toBe(false);
    expect(
      hasOpaqueCssBackgroundImage("linear-gradient(#fff, #000)", {
        backgroundClip: "border-box",
        backgroundSize: "50% 50%",
        backgroundRepeat: "no-repeat no-repeat",
      }),
    ).toBe(false);
    expect(
      hasOpaqueCssBackgroundImage("linear-gradient(#fff, #000)", {
        backgroundClip: "border-box",
        backgroundSize: "20px 20px",
        backgroundRepeat: "space",
      }),
    ).toBe(false);
  });

  it("combines backgroundColor and backgroundImage in hasOpaqueCssBackdrop", () => {
    expect(
      hasOpaqueCssBackdrop({
        backgroundColor: "rgb(0, 0, 0)",
        backgroundImage: "none",
        backgroundClip: "border-box",
        backgroundSize: "auto",
        backgroundRepeat: "repeat",
      }),
    ).toBe(true);
    expect(
      hasOpaqueCssBackdrop({
        backgroundColor: "rgba(0, 0, 0, 0)",
        backgroundImage: "linear-gradient(rgb(29, 78, 216), rgb(225, 29, 72))",
        backgroundClip: "border-box",
        backgroundSize: "auto",
        backgroundRepeat: "repeat",
      }),
    ).toBe(true);
    expect(
      hasOpaqueCssBackdrop({
        backgroundColor: "oklab(0 0 0 / 0.45)",
        backgroundImage: "none",
        backgroundClip: "border-box",
        backgroundSize: "auto",
        backgroundRepeat: "repeat",
      }),
    ).toBe(false);
  });
});

describe("Desktop native translucent backdrop detection", () => {
  beforeEach(() => {
    document.documentElement.className = "";
    document.documentElement.removeAttribute("data-spirit-appearance");
    document.body.innerHTML = "";
  });

  afterEach(() => {
    document.documentElement.className = "";
    document.documentElement.removeAttribute("data-spirit-appearance");
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("returns false when not in a native translucent Desktop document", () => {
    document.documentElement.className = "dark";
    const span = document.createElement("span");
    span.className = "text-muted-foreground";
    document.body.appendChild(span);

    expect(isNativeTranslucencyActive(document)).toBe(false);
    expect(hasNativeTranslucentBackdrop(span)).toBe(false);

    document.documentElement.className = `dark ${DESKTOP_NATIVE_CLASS}`;
    expect(isNativeTranslucencyActive(document)).toBe(false);
    expect(hasNativeTranslucentBackdrop(span)).toBe(false);
  });

  it("classifies translucent surfaces as true and opaque islands as false in Desktop native translucency", () => {
    document.documentElement.className = `dark ${DESKTOP_NATIVE_CLASS} ${DESKTOP_TRANSLUCENCY_CLASS}`;
    document.documentElement.style.backgroundColor = "rgba(0, 0, 0, 0)";
    document.body.style.backgroundColor = "rgba(0, 0, 0, 0)";

    const sidebar = document.createElement("div");
    sidebar.style.backgroundColor = "rgba(0, 0, 0, 0.45)";
    const sidebarLabel = document.createElement("span");
    sidebarLabel.className = "text-chrome-secondary-label";
    sidebar.appendChild(sidebarLabel);

    const opaqueCard = document.createElement("div");
    opaqueCard.style.backgroundColor = "rgb(9, 9, 9)";
    const cardMuted = document.createElement("span");
    cardMuted.className = "text-muted-foreground";
    opaqueCard.appendChild(cardMuted);

    const gradientCard = document.createElement("div");
    gradientCard.style.backgroundColor = "rgba(0, 0, 0, 0)";
    gradientCard.style.backgroundImage =
      "linear-gradient(126deg, rgb(21, 41, 114), rgb(73, 127, 237))";
    const gradientSubtitle = document.createElement("p");
    gradientSubtitle.className = "text-translucent-blend";
    gradientCard.appendChild(gradientSubtitle);

    const opaqueInput = document.createElement("input");
    opaqueInput.className = "bg-card placeholder:text-foreground-subtle";
    opaqueInput.style.backgroundColor = "rgb(0, 0, 0)";

    const transparentInput = document.createElement("input");
    transparentInput.className = "bg-background/50 placeholder:text-foreground-subtle";
    transparentInput.style.backgroundColor = "rgba(0, 0, 0, 0)";

    document.body.append(sidebar, opaqueCard, gradientCard, opaqueInput, transparentInput);

    syncNativeTranslucentBackdrop(document);

    expect(sidebarLabel.getAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe("true");
    expect(cardMuted.getAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe("false");
    expect(gradientSubtitle.getAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe("false");
    expect(opaqueInput.getAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe("false");
    expect(transparentInput.getAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe("true");
  });

  it("skips non-form-control bg-* excluded wrappers and opaque-own-backdrop boxes", () => {
    document.documentElement.className = `dark ${DESKTOP_NATIVE_CLASS} ${DESKTOP_TRANSLUCENCY_CLASS}`;
    document.documentElement.style.backgroundColor = "rgba(0, 0, 0, 0)";
    document.body.style.backgroundColor = "rgba(0, 0, 0, 0)";

    const bgCardWrapper = document.createElement("div");
    bgCardWrapper.className = "bg-card text-muted-foreground";
    bgCardWrapper.style.backgroundColor = "rgb(9, 9, 9)";
    const nestedLabel = document.createElement("span");
    nestedLabel.className = "text-muted-foreground";
    bgCardWrapper.appendChild(nestedLabel);

    const composerWrapper = document.createElement("div");
    composerWrapper.className = "bg-composer-surface/92 text-muted-foreground";
    composerWrapper.style.backgroundColor = "rgba(12, 12, 12, 0.92)";

    const chromeWrapper = document.createElement("div");
    chromeWrapper.className = "bg-chrome-background/80 text-muted-foreground";
    chromeWrapper.style.backgroundColor = "rgba(0, 0, 0, 0.8)";

    const inlineOpaqueBox = document.createElement("div");
    inlineOpaqueBox.className = "text-muted-foreground";
    inlineOpaqueBox.style.backgroundColor = "rgb(18, 18, 18)";

    const textarea = document.createElement("textarea");
    textarea.className = "bg-composer-surface/92 placeholder:text-muted-foreground";
    textarea.style.backgroundColor = "rgba(12, 12, 12, 0.92)";

    document.body.append(bgCardWrapper, composerWrapper, chromeWrapper, inlineOpaqueBox, textarea);

    syncNativeTranslucentBackdrop(document);

    expect(bgCardWrapper.hasAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe(false);
    expect(nestedLabel.getAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe("false");
    expect(composerWrapper.hasAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe(false);
    expect(chromeWrapper.hasAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe(false);
    expect(inlineOpaqueBox.hasAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe(false);
    expect(textarea.getAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe("true");
  });

  it("cleans stale attributes on an Element root itself and works across iframe realms", () => {
    document.documentElement.className = `dark ${DESKTOP_NATIVE_CLASS} ${DESKTOP_TRANSLUCENCY_CLASS}`;
    document.documentElement.style.backgroundColor = "rgba(0, 0, 0, 0)";
    document.body.style.backgroundColor = "rgba(0, 0, 0, 0)";

    const rootEl = document.createElement("span");
    rootEl.className = "text-muted-foreground";
    document.body.appendChild(rootEl);

    syncNativeTranslucentBackdrop(rootEl);
    expect(rootEl.getAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe("true");

    rootEl.className = "text-foreground";
    syncNativeTranslucentBackdrop(rootEl);
    expect(rootEl.hasAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe(false);

    rootEl.className = "text-muted-foreground";
    syncNativeTranslucentBackdrop(rootEl);
    expect(rootEl.getAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe("true");
    rootEl.setAttribute("data-spirit-no-plus-lighter", "");
    syncNativeTranslucentBackdrop(rootEl);
    expect(rootEl.hasAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe(false);

    // Cross-realm iframe document / element (instanceof Document/Element would fail)
    const iframe = document.createElement("iframe");
    document.body.appendChild(iframe);
    const iframeDoc = iframe.contentDocument!;
    expect(iframeDoc instanceof Document).toBe(false);
    iframeDoc.documentElement.className = `dark ${DESKTOP_NATIVE_CLASS} ${DESKTOP_TRANSLUCENCY_CLASS}`;
    iframeDoc.documentElement.style.backgroundColor = "rgba(0, 0, 0, 0)";
    iframeDoc.body.style.backgroundColor = "rgba(0, 0, 0, 0)";
    const iframeSpan = iframeDoc.createElement("span");
    iframeSpan.className = "text-muted-foreground";
    iframeDoc.body.appendChild(iframeSpan);

    syncNativeTranslucentBackdrop(iframeDoc);
    expect(iframeSpan.getAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe("true");

    iframeSpan.className = "text-foreground";
    syncNativeTranslucentBackdrop(iframeSpan);
    expect(iframeSpan.hasAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe(false);
  });

  it("filters layout/shimmer style mutations and text-only childList updates, while honoring data-spirit-no-plus-lighter", async () => {
    const rafCallbacks: FrameRequestCallback[] = [];
    const rafSpy = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

    document.documentElement.className = `dark ${DESKTOP_NATIVE_CLASS} ${DESKTOP_TRANSLUCENCY_CLASS}`;
    document.documentElement.style.backgroundColor = "rgba(0, 0, 0, 0)";
    document.body.style.backgroundColor = "rgba(0, 0, 0, 0)";

    const keepalive = document.createElement("div");
    keepalive.setAttribute("data-scroll-hover-keepalive", "");
    keepalive.style.width = "1px";

    const skeleton = document.createElement("div");
    skeleton.setAttribute("data-slot", "skeleton");

    const pane = document.createElement("div");
    pane.style.backgroundColor = "rgba(0, 0, 0, 0.5)";
    pane.style.width = "200px";

    const label = document.createElement("span");
    label.className = "text-muted-foreground";
    label.textContent = "initial";
    pane.appendChild(label);
    document.body.append(keepalive, skeleton, pane);

    const stop = observeNativeTranslucentBackdrop(document);
    expect(label.getAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe("true");
    expect(rafSpy).toHaveBeenCalledTimes(0);

    keepalive.style.width = "0.5px";
    skeleton.style.setProperty("--skeleton-shimmer-local-x", "120px");
    pane.style.width = "240px";
    const textNode = document.createTextNode(" chunk");
    label.appendChild(textNode);
    await Promise.resolve();
    expect(rafSpy).toHaveBeenCalledTimes(0);

    pane.style.setProperty("--background", "#000000");
    await Promise.resolve();
    expect(rafSpy).toHaveBeenCalledTimes(1);
    while (rafCallbacks.length > 0) {
      rafCallbacks.shift()!(16);
    }

    label.setAttribute("data-spirit-no-plus-lighter", "");
    await Promise.resolve();
    expect(rafSpy).toHaveBeenCalledTimes(2);
    while (rafCallbacks.length > 0) {
      rafCallbacks.shift()!(32);
    }
    expect(label.hasAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe(false);

    label.removeAttribute("data-spirit-no-plus-lighter");
    await Promise.resolve();
    expect(rafSpy).toHaveBeenCalledTimes(3);
    while (rafCallbacks.length > 0) {
      rafCallbacks.shift()!(48);
    }
    expect(label.getAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe("true");

    stop();
  });

  it("short-circuits scans in Light Mode and wakes when a dark island appears", async () => {
    const rafCallbacks: FrameRequestCallback[] = [];
    const rafSpy = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

    document.documentElement.className = `${DESKTOP_NATIVE_CLASS} ${DESKTOP_TRANSLUCENCY_CLASS}`;
    document.documentElement.style.backgroundColor = "rgba(0, 0, 0, 0)";
    document.body.style.backgroundColor = "rgba(0, 0, 0, 0)";

    const lightLabel = document.createElement("span");
    lightLabel.className = "text-muted-foreground";
    document.body.appendChild(lightLabel);

    const stop = observeNativeTranslucentBackdrop(document);
    expect(lightLabel.hasAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe(false);

    lightLabel.style.backgroundColor = "rgb(10, 10, 10)";
    const extra = document.createElement("div");
    extra.className = "text-muted-foreground";
    document.body.appendChild(extra);
    await Promise.resolve();
    expect(rafSpy).toHaveBeenCalledTimes(0);
    expect(extra.hasAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe(false);

    const darkIsland = document.createElement("div");
    darkIsland.setAttribute("data-spirit-appearance", "dark");
    darkIsland.style.backgroundColor = "rgba(0, 0, 0, 0.5)";
    const islandLabel = document.createElement("span");
    islandLabel.className = "text-muted-foreground";
    darkIsland.appendChild(islandLabel);
    document.body.appendChild(darkIsland);
    await Promise.resolve();
    expect(rafSpy).toHaveBeenCalledTimes(1);
    while (rafCallbacks.length > 0) {
      rafCallbacks.shift()!(16);
    }
    expect(islandLabel.getAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe("true");

    darkIsland.remove();
    await Promise.resolve();
    while (rafCallbacks.length > 0) {
      rafCallbacks.shift()!(32);
    }
    expect(extra.hasAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe(false);
    const countAfterReturnToLight = rafSpy.mock.calls.length;

    const another = document.createElement("span");
    another.className = "text-muted-foreground";
    document.body.appendChild(another);
    await Promise.resolve();
    expect(rafSpy).toHaveBeenCalledTimes(countAfterReturnToLight);

    stop();
  });

  it("attaches a one-shot DOMContentLoaded listener when doc.body is initially null and cleans up on dispose", async () => {
    const iframe = document.createElement("iframe");
    document.body.appendChild(iframe);
    const earlyDoc = iframe.contentDocument!;
    const earlyWin = iframe.contentWindow!;
    const rafCallbacks: FrameRequestCallback[] = [];
    vi.spyOn(earlyWin, "requestAnimationFrame").mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    vi.spyOn(earlyWin, "cancelAnimationFrame").mockImplementation(() => {});

    earlyDoc.documentElement.className = `dark ${DESKTOP_NATIVE_CLASS} ${DESKTOP_TRANSLUCENCY_CLASS}`;
    earlyDoc.documentElement.style.backgroundColor = "rgba(0, 0, 0, 0)";
    const savedBody = earlyDoc.body;
    savedBody.remove();
    expect(earlyDoc.body).toBeNull();

    const stopEarly = observeNativeTranslucentBackdrop(earlyDoc);
    stopEarly();
    earlyDoc.documentElement.appendChild(savedBody);
    const skippedLabel = earlyDoc.createElement("span");
    skippedLabel.className = "text-muted-foreground";
    savedBody.appendChild(skippedLabel);
    earlyDoc.dispatchEvent(new Event("DOMContentLoaded"));
    expect(skippedLabel.hasAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe(false);

    savedBody.remove();
    expect(earlyDoc.body).toBeNull();
    const stopActive = observeNativeTranslucentBackdrop(earlyDoc);
    earlyDoc.documentElement.appendChild(savedBody);
    savedBody.style.backgroundColor = "rgba(0, 0, 0, 0)";
    earlyDoc.dispatchEvent(new Event("DOMContentLoaded"));
    expect(skippedLabel.getAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe("true");

    const addedLabel = earlyDoc.createElement("span");
    addedLabel.className = "text-muted-foreground";
    savedBody.appendChild(addedLabel);
    await Promise.resolve();
    while (rafCallbacks.length > 0) {
      rafCallbacks.shift()!(16);
    }
    expect(addedLabel.getAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe("true");

    stopActive();
  });

  it("updates dynamically via observeNativeTranslucentBackdrop and cleans up when translucency turns off", async () => {
    const rafCallbacks: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

    document.documentElement.className = `dark ${DESKTOP_NATIVE_CLASS} ${DESKTOP_TRANSLUCENCY_CLASS}`;
    document.documentElement.style.backgroundColor = "rgba(0, 0, 0, 0)";
    document.body.style.backgroundColor = "rgba(0, 0, 0, 0)";

    const host = document.createElement("div");
    host.style.backgroundColor = "rgba(0, 0, 0, 0.7)";
    const label = document.createElement("span");
    label.className = "text-muted-foreground";
    host.appendChild(label);
    document.body.appendChild(host);

    const stop = observeNativeTranslucentBackdrop(document);

    expect(label.getAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe("true");

    host.style.backgroundColor = "rgb(0, 0, 0)";
    await Promise.resolve();
    while (rafCallbacks.length > 0) {
      rafCallbacks.shift()!(16);
    }
    expect(label.getAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe("false");

    label.className = "text-foreground";
    await Promise.resolve();
    while (rafCallbacks.length > 0) {
      rafCallbacks.shift()!(32);
    }
    expect(label.hasAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe(false);

    label.className = "text-muted-foreground/75";
    await Promise.resolve();
    while (rafCallbacks.length > 0) {
      rafCallbacks.shift()!(48);
    }
    expect(label.getAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe("false");

    document.documentElement.classList.remove(DESKTOP_TRANSLUCENCY_CLASS);
    await Promise.resolve();
    expect(label.hasAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe(false);

    stop();
  });

  it("crosses Shadow DOM boundaries when checking ancestor backdrops", () => {
    document.documentElement.className = `dark ${DESKTOP_NATIVE_CLASS} ${DESKTOP_TRANSLUCENCY_CLASS}`;
    document.documentElement.style.backgroundColor = "rgba(0, 0, 0, 0)";
    document.body.style.backgroundColor = "rgba(0, 0, 0, 0)";

    const opaqueHost = document.createElement("div");
    opaqueHost.style.backgroundColor = "rgb(12, 12, 12)";
    const shadowOpaque = opaqueHost.attachShadow({ mode: "open" });
    const shadowLabelOpaque = document.createElement("span");
    shadowLabelOpaque.className = "text-muted-foreground";
    shadowOpaque.appendChild(shadowLabelOpaque);

    const translucentHost = document.createElement("div");
    translucentHost.style.backgroundColor = "rgba(0, 0, 0, 0.45)";
    const shadowTranslucent = translucentHost.attachShadow({ mode: "open" });
    const shadowLabelTranslucent = document.createElement("span");
    shadowLabelTranslucent.className = "text-muted-foreground";
    shadowTranslucent.appendChild(shadowLabelTranslucent);

    document.body.append(opaqueHost, translucentHost);

    expect(hasNativeTranslucentBackdrop(shadowLabelOpaque)).toBe(false);
    expect(hasNativeTranslucentBackdrop(shadowLabelTranslucent)).toBe(true);
  });

  it("scopes observer syncs to dirty subtrees, reuses ancestor opacity cache on childList inserts, and skips data-spirit-no-plus-lighter subtrees", async () => {
    const rafCallbacks: FrameRequestCallback[] = [];
    const rafSpy = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

    document.documentElement.className = `dark ${DESKTOP_NATIVE_CLASS} ${DESKTOP_TRANSLUCENCY_CLASS}`;
    document.documentElement.style.backgroundColor = "rgba(0, 0, 0, 0)";
    document.body.style.backgroundColor = "rgba(0, 0, 0, 0)";

    const untouchedBranch = document.createElement("div");
    untouchedBranch.style.backgroundColor = "rgba(0, 0, 0, 0.45)";
    const untouchedLabel = document.createElement("span");
    untouchedLabel.className = "text-muted-foreground";
    untouchedBranch.appendChild(untouchedLabel);

    const activeBranch = document.createElement("div");
    activeBranch.style.backgroundColor = "rgba(0, 0, 0, 0.45)";

    const noBlendContainer = document.createElement("div");
    noBlendContainer.setAttribute("data-spirit-no-plus-lighter", "");
    const noBlendChild = document.createElement("span");
    noBlendChild.className = "text-muted-foreground";
    noBlendContainer.appendChild(noBlendChild);

    document.body.append(untouchedBranch, activeBranch, noBlendContainer);

    const stop = observeNativeTranslucentBackdrop(document);
    expect(untouchedLabel.getAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe("true");
    expect(noBlendChild.hasAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe(false);

    const origGetComputedStyle = window.getComputedStyle.bind(window);
    const inspectedElements: Element[] = [];
    vi.spyOn(window, "getComputedStyle").mockImplementation((el, pseudo) => {
      inspectedElements.push(el);
      return origGetComputedStyle(el, pseudo);
    });

    // Appending a leaf token span without translucent classes should schedule zero rAFs.
    const tokenSpan = document.createElement("span");
    tokenSpan.className = "shiki-token";
    activeBranch.appendChild(tokenSpan);
    await Promise.resolve();
    expect(rafSpy).toHaveBeenCalledTimes(0);

    // Appending inside data-spirit-no-plus-lighter should schedule zero rAFs and leave children unmarked.
    const extraNoBlend = document.createElement("span");
    extraNoBlend.className = "text-muted-foreground";
    noBlendContainer.appendChild(extraNoBlend);
    await Promise.resolve();
    expect(rafSpy).toHaveBeenCalledTimes(0);
    expect(extraNoBlend.hasAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe(false);

    // Appending a translucent label in activeBranch only inspects activeBranch, never untouchedBranch.
    const dynamicLabel1 = document.createElement("span");
    dynamicLabel1.className = "text-muted-foreground";
    activeBranch.appendChild(dynamicLabel1);
    await Promise.resolve();
    expect(rafSpy).toHaveBeenCalledTimes(1);
    while (rafCallbacks.length > 0) {
      rafCallbacks.shift()!(16);
    }
    expect(dynamicLabel1.getAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe("true");
    expect(inspectedElements).not.toContain(untouchedBranch);
    expect(inspectedElements).not.toContain(untouchedLabel);

    // Second childList insert under the same ancestors hits observerOpaqueCache for activeBranch/body/html.
    inspectedElements.length = 0;
    const dynamicLabel2 = document.createElement("span");
    dynamicLabel2.className = "text-chrome-secondary-label/80";
    activeBranch.appendChild(dynamicLabel2);
    await Promise.resolve();
    while (rafCallbacks.length > 0) {
      rafCallbacks.shift()!(32);
    }
    expect(dynamicLabel2.getAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe("true");
    expect(inspectedElements).toEqual([dynamicLabel2]);

    // Toggling data-spirit-no-plus-lighter off on the container classifies its descendants,
    // and toggling it back on clears them.
    noBlendContainer.removeAttribute("data-spirit-no-plus-lighter");
    await Promise.resolve();
    while (rafCallbacks.length > 0) {
      rafCallbacks.shift()!(48);
    }
    expect(noBlendChild.getAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe("true");
    expect(extraNoBlend.getAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe("true");

    noBlendContainer.setAttribute("data-spirit-no-plus-lighter", "");
    await Promise.resolve();
    while (rafCallbacks.length > 0) {
      rafCallbacks.shift()!(64);
    }
    expect(noBlendChild.hasAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe(false);
    expect(extraNoBlend.hasAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe(false);

    // Theme toggle off clears all attributes; toggling back to dark reclassifies all valid labels.
    document.documentElement.classList.remove("dark");
    await Promise.resolve();
    expect(untouchedLabel.hasAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe(false);
    expect(dynamicLabel1.hasAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe(false);

    document.documentElement.classList.add("dark");
    await Promise.resolve();
    expect(untouchedLabel.getAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe("true");
    expect(dynamicLabel1.getAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe("true");
    expect(noBlendChild.hasAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe(false);

    stop();
  });

  it("matches translucent-text candidate classes identically to TRANSLUCENT_TEXT_BLEND_SELECTOR", () => {
    document.documentElement.className = `dark ${DESKTOP_NATIVE_CLASS} ${DESKTOP_TRANSLUCENCY_CLASS}`;
    document.documentElement.style.backgroundColor = "rgba(0, 0, 0, 0)";
    document.body.style.backgroundColor = "rgba(0, 0, 0, 0)";

    const cases: Array<[string, boolean]> = [
      ["text-muted-foreground", true],
      ["flex\ttext-foreground-subtle\nitems-center", true],
      ["text-chrome-secondary-label/75", true],
      ["foo dark:text-muted-foreground/60 bar", true],
      ["dark:text-foreground-subtle/50", true],
      ["placeholder:text-muted-foreground", true],
      ["text-site-muted", true],
      ["text-translucent-blend", true],
      ["text-muted-foreground-extra", false],
      ["my-text-muted-foreground", false],
      ["text-foreground", false],
      ["bg-card text-muted-foreground", false],
    ];

    for (const [className, expectedMarked] of cases) {
      const el = document.createElement("span");
      el.className = className;
      document.body.appendChild(el);
      syncNativeTranslucentBackdrop(el);
      expect(el.hasAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR), className).toBe(expectedMarked);
      el.remove();
    }
  });

  it("invalidates cached ancestor opacity on DOM re-parenting and wrapped <style> insertions", async () => {
    const rafCallbacks: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

    document.documentElement.className = `dark ${DESKTOP_NATIVE_CLASS} ${DESKTOP_TRANSLUCENCY_CLASS}`;
    document.documentElement.style.backgroundColor = "rgba(0, 0, 0, 0)";
    document.body.style.backgroundColor = "rgba(0, 0, 0, 0)";

    const translucentHost = document.createElement("div");
    translucentHost.style.backgroundColor = "rgba(0, 0, 0, 0.45)";
    const opaqueHost = document.createElement("div");
    opaqueHost.className = "opaque-scope";
    opaqueHost.style.backgroundColor = "rgba(0, 0, 0, 0)";

    const card = document.createElement("div");
    card.className = "scoped-card";
    const initialChild = document.createElement("span");
    initialChild.className = "text-muted-foreground";
    card.appendChild(initialChild);
    translucentHost.appendChild(card);

    const styleEl = document.createElement("style");
    styleEl.textContent = ".opaque-scope .scoped-card { background-color: rgb(10, 10, 10); }";
    document.head.appendChild(styleEl);
    document.body.append(translucentHost, opaqueHost);

    const stop = observeNativeTranslucentBackdrop(document);
    try {
      expect(initialChild.getAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe("true");

      // Remove child and re-parent cached `card` into `opaqueHost` (where its computed bg becomes opaque).
      initialChild.remove();
      opaqueHost.appendChild(card);
      await Promise.resolve();
      while (rafCallbacks.length > 0) {
        rafCallbacks.shift()!(16);
      }

      // A newly appended translucent label inside the re-parented card must see the fresh opaque backdrop.
      const movedChild = document.createElement("span");
      movedChild.className = "text-muted-foreground";
      card.appendChild(movedChild);
      await Promise.resolve();
      while (rafCallbacks.length > 0) {
        rafCallbacks.shift()!(32);
      }
      expect(movedChild.getAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe("false");

      // Inserting a wrapper containing a nested <style> triggers full resync.
      const standalone = document.createElement("span");
      standalone.className = "text-muted-foreground";
      translucentHost.appendChild(standalone);
      await Promise.resolve();
      while (rafCallbacks.length > 0) {
        rafCallbacks.shift()!(48);
      }
      expect(standalone.getAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe("true");

      const wrapper = document.createElement("div");
      const nestedStyle = document.createElement("style");
      nestedStyle.textContent = ".translucent-now-opaque { background-color: rgb(15, 15, 15); }";
      wrapper.appendChild(nestedStyle);
      translucentHost.className = "translucent-now-opaque";
      translucentHost.style.backgroundColor = "";
      document.body.appendChild(wrapper);
      await Promise.resolve();
      while (rafCallbacks.length > 0) {
        rafCallbacks.shift()!(64);
      }
      expect(standalone.getAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe("false");
    } finally {
      stop();
      styleEl.remove();
    }
  });
});
