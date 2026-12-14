/** @vitest-environment jsdom */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { scrollMarkdownFragmentIntoView } from "./markdown-fragment-link.js";
import {
  createMarkdownMessageComponents,
  MarkdownStreamingContext,
  type MarkdownLinkComponentProps,
} from "./markdown-message-components.js";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  document.documentElement.classList.remove("spirit-reduce-motion");
  if (typeof globalThis.CSS === "undefined" || typeof globalThis.CSS.escape !== "function") {
    vi.stubGlobal("CSS", {
      escape: (value: string) => value.replace(/([^\w-])/g, "\\$1"),
    });
  }
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
  document.documentElement.classList.remove("spirit-reduce-motion");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("createMarkdownMessageComponents", () => {
  it("does not leak streaming onto native <a> via default TextLink, while forwarding it to custom linkComponent", () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const defaultComponents = createMarkdownMessageComponents();
    const DefaultAnchor = defaultComponents.a;

    act(() => {
      root.render(
        <MarkdownStreamingContext.Provider value={false}>
          <DefaultAnchor href="https://example.com">Example</DefaultAnchor>
        </MarkdownStreamingContext.Provider>,
      );
    });

    const anchor = container.querySelector<HTMLAnchorElement>("a")!;
    expect(anchor).toBeTruthy();
    expect(anchor.hasAttribute("streaming")).toBe(false);
    expect(consoleError).not.toHaveBeenCalled();

    const receivedProps: MarkdownLinkComponentProps[] = [];
    function CustomLink({ streaming, muted, ...props }: MarkdownLinkComponentProps) {
      receivedProps.push({ streaming, muted, ...props });
      return <a {...props} data-streaming={String(Boolean(streaming))} />;
    }
    const customComponents = createMarkdownMessageComponents(
      undefined,
      "default",
      undefined,
      undefined,
      "default",
      false,
      undefined,
      undefined,
      undefined,
      undefined,
      CustomLink,
      false,
    );
    const CustomAnchor = customComponents.a;

    act(() => {
      root.render(
        <MarkdownStreamingContext.Provider value={true}>
          <CustomAnchor href="https://example.com">Custom</CustomAnchor>
        </MarkdownStreamingContext.Provider>,
      );
    });

    expect(receivedProps).toHaveLength(1);
    expect(receivedProps[0]?.streaming).toBe(true);
    expect(container.querySelector("a")?.getAttribute("data-streaming")).toBe("true");
  });

  it("renders h5 and h6 headings with slugified ids", () => {
    const components = createMarkdownMessageComponents();
    const H5 = components.h5;
    const H6 = components.h6;

    act(() => {
      root.render(
        <div>
          <H5>Deep Section</H5>
          <H6>Fine Detail</H6>
        </div>,
      );
    });

    expect(container.querySelector("h5")?.id).toBe("deep-section");
    expect(container.querySelector("h6")?.id).toBe("fine-detail");
  });
});

describe("scrollMarkdownFragmentIntoView", () => {
  it("resolves fragment targets inside the current markdown root before the outer scroll viewport", () => {
    container.innerHTML = `
      <div data-radix-scroll-area-viewport>
        <div data-spirit-markdown-root id="msg-1">
          <h2 id="overview">Message 1 Overview</h2>
        </div>
        <div data-spirit-markdown-root id="msg-2">
          <a id="link-local" href="#overview">Local Overview</a>
          <a id="link-cross" href="#earlier-only">Earlier Only</a>
          <h2 id="overview">Message 2 Overview</h2>
        </div>
        <div data-spirit-markdown-root id="msg-3">
          <h2 id="earlier-only">Earlier Only Target</h2>
        </div>
      </div>
    `;

    const msg1Overview = container.querySelector<HTMLElement>("#msg-1 #overview")!;
    const msg2Overview = container.querySelector<HTMLElement>("#msg-2 #overview")!;
    const crossTarget = container.querySelector<HTMLElement>("#msg-3 #earlier-only")!;
    const msg1Scroll = vi.fn();
    const msg2Scroll = vi.fn();
    const crossScroll = vi.fn();
    msg1Overview.scrollIntoView = msg1Scroll;
    msg2Overview.scrollIntoView = msg2Scroll;
    crossTarget.scrollIntoView = crossScroll;

    const localLink = container.querySelector<HTMLAnchorElement>("#link-local")!;
    expect(scrollMarkdownFragmentIntoView("#overview", localLink)).toBe(true);
    expect(msg2Scroll).toHaveBeenCalledWith({ behavior: "smooth", block: "start" });
    expect(msg1Scroll).not.toHaveBeenCalled();

    const crossLink = container.querySelector<HTMLAnchorElement>("#link-cross")!;
    expect(scrollMarkdownFragmentIntoView("#earlier-only", crossLink)).toBe(true);
    expect(crossScroll).toHaveBeenCalledWith({ behavior: "smooth", block: "start" });
  });

  it("uses instant scrolling when html.spirit-reduce-motion or prefers-reduced-motion is active", () => {
    container.innerHTML = `
      <div data-spirit-markdown-root>
        <a id="toc" href="#details">Details</a>
        <h5 id="details">Details</h5>
      </div>
    `;
    const anchor = container.querySelector<HTMLAnchorElement>("#toc")!;
    const heading = container.querySelector<HTMLElement>("#details")!;
    const scrollIntoView = vi.fn();
    heading.scrollIntoView = scrollIntoView;

    document.documentElement.classList.add("spirit-reduce-motion");
    expect(scrollMarkdownFragmentIntoView("#details", anchor)).toBe(true);
    expect(scrollIntoView).toHaveBeenLastCalledWith({ behavior: "auto", block: "start" });

    document.documentElement.classList.remove("spirit-reduce-motion");
    vi.stubGlobal(
      "matchMedia",
      vi.fn((query: string) => ({
        matches: query === "(prefers-reduced-motion: reduce)",
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    );
    expect(scrollMarkdownFragmentIntoView("#details", anchor)).toBe(true);
    expect(scrollIntoView).toHaveBeenLastCalledWith({ behavior: "auto", block: "start" });
  });
});
