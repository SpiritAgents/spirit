/** @vitest-environment jsdom */

import { product } from "@spiritagent/product";
import "./setup";

import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { Streamdown } from "streamdown";
import { expect, test, vi } from "vitest";

import { SpiritStreamdownMarkdown } from "@spiritagent/ui/rendering/spirit-streamdown-markdown";
import { MarkdownImageSource } from "@spiritagent/ui/rendering/markdown-image";
import { createMarkdownMessageComponents } from "@spiritagent/ui/rendering/markdown-message-components";
import { streamdownRehypePlugins } from "@spiritagent/ui/rendering/markdown-streamdown-plugins";
import { streamdownUrlTransform } from "@spiritagent/ui/rendering/markdown-url-transform";

const darkPreview = `data:image/svg+xml;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10" fill="white"/></svg>')}`;
const lightPreview = `data:image/svg+xml;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10" fill="black"/></svg>')}`;

test.each([false, true])(
  "remote Markdown media render unavailable cards without reads (streaming=%s)",
  async (streaming) => {
    const read = vi.fn(async () => null);
    const { container } = render(
      <SpiritStreamdownMarkdown
        resolvedDark={false}
        streaming={streaming}
        content={`![Landscape](https://example.com/photo.png)

![Diagram](//example.com/chart.png)

![Icon](http://example.com/icon.png)

<video src="https://example.com/movie.mp4" poster="https://example.com/poster.png" controls></video>`}
        localImageBaseDir="/workspace"
        readLocalImagePreviewDataUrl={read}
        readLocalVideoPreviewUrl={read}
        readManagedImagePreviewDataUrl={read}
        readManagedVideoPreviewUrl={read}
      />,
    );
    await waitFor(() => expect(container.querySelectorAll('[role="img"]')).toHaveLength(4));
    const cards = Array.from(container.querySelectorAll('[role="img"]'));
    for (const [index, alt] of ["Landscape", "Diagram", "Icon"].entries()) {
      expect(cards[index].getAttribute("aria-label")).toContain(alt);
    }
    expect(container.querySelector("img, video, [src], [srcset], [poster]")).toBeNull();
    expect(read).not.toHaveBeenCalled();
  },
);

test.each([false, true])(
  "remote picture candidates cannot override a local fallback (allowHtml=%s)",
  async (allowHtml) => {
    const read = vi.fn(async () => lightPreview);
    const { container } = render(
      <SpiritStreamdownMarkdown
        resolvedDark={false}
        allowHtml={allowHtml}
        content={`<picture><source srcset="https://example.com/image.svg 2x, //example.com/other.svg 1x"><img src="./preview.svg" alt="Diagram" srcset="https://example.com/override.svg"></picture>`}
        localImageBaseDir="/workspace"
        readLocalImagePreviewDataUrl={read}
      />,
    );
    await waitFor(() =>
      expect(container.querySelector("img")?.getAttribute("src")).toBe(lightPreview),
    );
    expect(container.querySelector("[srcset], source[src]")).toBeNull();
    expect(read).toHaveBeenCalledExactlyOnceWith("/workspace/preview.svg");
  },
);

test.each([false, true])(
  "a linked picture can select approved candidates over a blocked fallback (allowHtml=%s)",
  async (allowHtml) => {
    const href = "https://example.com/action";
    const managed = `${product.urlProtocol}://generated/image/preview.png`;
    const readLocal = vi.fn(async () => lightPreview);
    const readManaged = vi.fn(async () => darkPreview);
    const { container, getByRole } = render(
      <SpiritStreamdownMarkdown
        resolvedDark={false}
        allowHtml={allowHtml}
        content={`<a href="${href}"><picture><source media="(min-width: 600px)" srcset="https://example.com/remote.png 3x, ./preview.svg 1x, ${managed} 2x"><img src="https://example.com/fallback.png" alt="Diagram" width="120"></picture></a>`}
        localImageBaseDir="/workspace"
        readLocalImagePreviewDataUrl={readLocal}
        readManagedImagePreviewDataUrl={readManaged}
      />,
    );
    await waitFor(() =>
      expect(container.querySelector("picture > source")?.getAttribute("srcset")).toBe(
        `${lightPreview} 1x, ${darkPreview} 2x`,
      ),
    );
    expect(readLocal).toHaveBeenCalledExactlyOnceWith("/workspace/preview.svg");
    expect(readManaged).toHaveBeenCalledExactlyOnceWith(managed);
    expect(getByRole("link").getAttribute("href")).toBe(href);
    const image = container.querySelector<HTMLImageElement>("picture > img")!;
    expect(image.src).toMatch(/^data:image\//u);
    expect(getByRole("img", { name: /Diagram/u })).not.toBe(image);

    // jsdom doesn't select picture candidates when media conditions change.
    let selected = darkPreview;
    Object.defineProperty(image, "currentSrc", { get: () => selected });
    fireEvent.load(image);
    expect(getByRole("img", { name: "Diagram" })).toBe(image);
    expect(image.style.width).toBe("120px");
    selected = image.src;
    fireEvent.load(image);
    expect(getByRole("img", { name: /Diagram/u })).not.toBe(image);
  },
);

test("raw Markdown picture resolves both theme sources through the local image reader", async () => {
  const readLocal = vi.fn(async (filePath: string) =>
    filePath.endsWith("logo-light.svg") ? lightPreview : darkPreview,
  );
  const components = createMarkdownMessageComponents(
    undefined,
    "default",
    undefined,
    undefined,
    "default",
    true,
    readLocal,
    "/workspace",
    "/workspace",
  );
  const { container } = render(
    <Streamdown
      mode="static"
      components={components}
      rehypePlugins={streamdownRehypePlugins}
      urlTransform={streamdownUrlTransform}
    >
      {`<picture>
  <source media="(prefers-color-scheme: dark)" srcset="packages/brand/assets/logo-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="packages/brand/assets/logo-light.svg">
  <img src="packages/brand/assets/logo-dark.svg" width="120" alt="Spirit">
</picture>`}
    </Streamdown>,
  );

  const sources = container.querySelectorAll("picture > source");
  expect(sources).toHaveLength(2);
  expect(sources[0].getAttribute("srcset")).toBeNull();
  expect(sources[1].getAttribute("srcset")).toBeNull();
  await waitFor(() => {
    expect(sources[0].getAttribute("srcset")).toBe(darkPreview);
    expect(sources[1].getAttribute("srcset")).toBe(lightPreview);
    expect(container.querySelector("picture > img")?.getAttribute("src")).toBe(darkPreview);
  });
  expect(sources[0].getAttribute("media")).toBe("(prefers-color-scheme: dark)");
  expect(sources[1].getAttribute("media")).toBe("(prefers-color-scheme: light)");
  expect(readLocal).toHaveBeenCalledWith("/workspace/packages/brand/assets/logo-dark.svg");
  expect(readLocal).toHaveBeenCalledWith("/workspace/packages/brand/assets/logo-light.svg");
});

test("picture sources keep local density descriptors and discard remote URLs containing commas", async () => {
  const readLocal = vi.fn(async () => darkPreview);
  const { container } = render(
    <picture>
      <MarkdownImageSource
        srcSet="./logo.svg 1x, https://example.com/logo,large.svg 2x"
        media="(min-width: 600px)"
        readLocalImagePreviewDataUrl={readLocal}
        localImageBaseDir="/workspace"
        localImageAllowedRootDir="/workspace"
      />
    </picture>,
  );
  await waitFor(() => {
    expect(container.querySelector("source")?.getAttribute("srcset")).toBe(`${darkPreview} 1x`);
  });
  expect(readLocal).toHaveBeenCalledExactlyOnceWith("/workspace/logo.svg");
});

test("picture sources reject unsafe URLs and paths outside the allowed workspace", async () => {
  const readLocal = vi.fn(async () => darkPreview);
  const { container } = render(
    <picture>
      <MarkdownImageSource
        srcSet="../../outside.svg 1x, http://example.com/logo.svg 2x, //example.com/logo.svg 3x, javascript:alert(1) 4x, data:image/png;base64,abc 5x, ./logo.svg 6x"
        readLocalImagePreviewDataUrl={readLocal}
        localImageBaseDir="/workspace/docs"
        localImageAllowedRootDir="/workspace"
      />
    </picture>,
  );
  await waitFor(() => {
    expect(container.querySelector("source")?.getAttribute("srcset")).toBe(`${darkPreview} 6x`);
  });
  expect(readLocal).toHaveBeenCalledExactlyOnceWith("/workspace/docs/logo.svg");
});

test("an unavailable source leaves the fallback image available", async () => {
  const readLocal = vi.fn(async () => {
    throw new Error("Image unavailable");
  });
  const { container } = render(
    <picture>
      <MarkdownImageSource
        srcSet="./missing.svg"
        readLocalImagePreviewDataUrl={readLocal}
        localImageBaseDir="/workspace"
      />
      <img src={darkPreview} alt="Fallback" />
    </picture>,
  );
  await act(async () => {});
  expect(readLocal).toHaveBeenCalledExactlyOnceWith("/workspace/missing.svg");
  expect(container.querySelector("source")?.getAttribute("srcset")).toBeNull();
  expect(container.querySelector("img")?.getAttribute("src")).toBe(darkPreview);
});

test("picture sources use the managed image reader", async () => {
  const reference = `${product.urlProtocol}://generated/image/preview.png`;
  const readManaged = vi.fn(async () => darkPreview);
  const { container } = render(
    <picture>
      <MarkdownImageSource
        srcSet={`${reference} 2x`}
        readManagedImagePreviewDataUrl={readManaged}
      />
    </picture>,
  );
  await waitFor(() => {
    expect(container.querySelector("source")?.getAttribute("srcset")).toBe(`${darkPreview} 2x`);
  });
  expect(readManaged).toHaveBeenCalledExactlyOnceWith(reference);
});

test("picture sources ignore late results after srcset changes", async () => {
  let resolveFirst!: (value: string | null) => void;
  const readLocal = vi.fn((filePath: string) =>
    filePath.endsWith("first.svg")
      ? new Promise<string | null>((resolve) => {
          resolveFirst = resolve;
        })
      : Promise.resolve(lightPreview),
  );
  const { container, rerender } = render(
    <MarkdownImageSource
      srcSet="./first.svg"
      readLocalImagePreviewDataUrl={readLocal}
      localImageBaseDir="/workspace"
    />,
  );
  expect(container.querySelector("source")?.getAttribute("srcset")).toBeNull();
  rerender(
    <MarkdownImageSource
      srcSet="./second.svg"
      readLocalImagePreviewDataUrl={readLocal}
      localImageBaseDir="/workspace"
    />,
  );
  await waitFor(() => {
    expect(container.querySelector("source")?.getAttribute("srcset")).toBe(lightPreview);
  });
  await act(async () => resolveFirst(darkPreview));
  expect(container.querySelector("source")?.getAttribute("srcset")).toBe(lightPreview);
});

test("managed Markdown images and videos still resolve through their host readers", async () => {
  const image = `${product.urlProtocol}://generated/image/preview.png`;
  const video = `${product.urlProtocol}://generated/video/preview.mp4`;
  const readImage = vi.fn(async () => darkPreview);
  const readVideo = vi.fn(async () => "blob:preview");
  const { container } = render(
    <SpiritStreamdownMarkdown
      resolvedDark={false}
      content={`![Preview](${image})\n\n<video src="${video}" poster="https://example.com/poster.png"></video>`}
      readManagedImagePreviewDataUrl={readImage}
      readManagedVideoPreviewUrl={readVideo}
    />,
  );
  await waitFor(() => {
    expect(container.querySelector("img")?.getAttribute("src")).toBe(darkPreview);
    expect(container.querySelector("video")?.getAttribute("src")).toBe("blob:preview");
  });
  expect(container.querySelector("[poster]")).toBeNull();
  expect(readImage).toHaveBeenCalledExactlyOnceWith(image);
  expect(readVideo).toHaveBeenCalledExactlyOnceWith(video);
});
