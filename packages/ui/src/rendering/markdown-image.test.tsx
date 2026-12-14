/** @vitest-environment jsdom */

import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { MarkdownImage } from "./markdown-image.js";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

function getAccessibleTextNodes(container: Element): string[] {
  const texts: string[] = [];
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    const parentElement = node.parentElement;
    if (parentElement && !parentElement.closest('[aria-hidden="true"]')) {
      const value = node.textContent?.trim();
      if (value) {
        texts.push(value);
      }
    }
    node = walker.nextNode();
  }
  return texts;
}

describe("MarkdownImage placeholders", () => {
  let host: HTMLDivElement | null = null;
  let root: Root | null = null;

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    host?.remove();
    host = null;
    vi.restoreAllMocks();
  });

  function renderInParagraph(element: ReactElement): HTMLDivElement {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root?.render(<p>{element}</p>);
    });
    return host;
  }

  it("renders unavailable placeholder as phrasing <span> inside <p> and preserves alt text", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const container = renderInParagraph(
      <MarkdownImage src="http://insecure.example/photo.png" alt="Architecture diagram" />,
    );

    expect(container.querySelector("p > div")).toBeNull();
    const placeholder = container.querySelector('p > span[role="img"]');
    expect(placeholder).not.toBeNull();
    expect(placeholder?.getAttribute("aria-label")).toBe(
      "Architecture diagram — error.unavailable",
    );
    expect(placeholder?.textContent).toContain("error.unavailable");
    expect(placeholder?.textContent).toContain("Architecture diagram");
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it("omits alt separator when alt is empty on unavailable images", () => {
    const container = renderInParagraph(<MarkdownImage src="" alt="   " />);

    const placeholder = container.querySelector('p > span[role="img"]');
    expect(placeholder?.getAttribute("aria-label")).toBe("error.unavailable");
  });

  it("renders loading placeholder as phrasing <span> inside <p> with non-hidden status text", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const pendingReader = () => new Promise<string | null>(() => {});
    const container = renderInParagraph(
      <MarkdownImage
        src="./preview.png"
        alt="Build chart"
        localImageBaseDir="/workspace"
        readLocalImagePreviewDataUrl={pendingReader}
      />,
    );

    expect(container.querySelector("p > div")).toBeNull();
    const placeholder = container.querySelector('p > span[role="status"]');
    expect(placeholder).not.toBeNull();
    expect(getAccessibleTextNodes(placeholder!)).toEqual(["Build chart — error.loading"]);
    expect(errorSpy).not.toHaveBeenCalled();

    act(() => {
      root?.render(
        <p>
          <MarkdownImage
            src="./preview-no-alt.png"
            localImageBaseDir="/workspace"
            readLocalImagePreviewDataUrl={pendingReader}
          />
        </p>,
      );
    });
    const noAltPlaceholder = container.querySelector('p > span[role="status"]');
    expect(noAltPlaceholder).not.toBeNull();
    expect(getAccessibleTextNodes(noAltPlaceholder!)).toEqual(["error.loading"]);
  });
});
