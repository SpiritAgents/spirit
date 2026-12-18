/** @vitest-environment jsdom */

import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { $createParagraphNode, $createTextNode, $getRoot, type LexicalEditor } from "lexical";
import { act, useEffect, useRef } from "react";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";

import { render } from "./test/render.js";
import { ThreadSidebarShell } from "./chrome/thread-sidebar-shell.js";
import { WorkspaceDisplayLabel } from "./chrome/workspace-display-label.js";
import { ElementChip, FileSnippetChip, PrDiffChip } from "./composer/chips/attachment-chips.js";
import { SkillChip } from "./composer/chips/skill-chip.js";
import { WorkspaceFileChip } from "./composer/chips/workspace-file-chip.js";
import { ComposerRichInput, type RichSegment } from "./composer/composer-rich-input.js";
import { ContextMenu, ContextMenuTrigger } from "./context-menu.js";
import { DirectionProvider, useDirection } from "./direction.js";
import { Kbd, KbdGroup } from "./kbd.js";
import { EditFileLineDeltaBadge } from "./rendering/edit-file-line-delta-badge.js";
import { createMarkdownMessageComponents } from "./rendering/markdown-message-components.js";
import { SpiritStreamdownMarkdown } from "./rendering/spirit-streamdown-markdown.js";
import { UnifiedDiffCodeView } from "./rendering/unified-diff-code-view.js";
import { useWorkspaceToolsShellHorizontalDivider } from "./rendering/use-workspace-tools-shell-horizontal-divider.js";
import { getWorkspaceToolsShellDividerInsetBounds } from "./rendering/workspace-tools-panel-edge.js";
import { junctionResizeCursor } from "./resize-cursor.js";
import { ScrollArea } from "./scroll-area.js";
import { Toaster } from "./sonner.js";

afterEach(() => {
  toast.dismiss();
  document.documentElement.removeAttribute("dir");
  for (const style of document.head.querySelectorAll("style")) {
    style.remove();
  }
});

describe("DirectionProvider & Radix RTL integration", () => {
  it("propagates dir to useDirection and Radix ScrollArea", () => {
    let observed = "";
    function Probe() {
      observed = useDirection();
      return <span data-probe={observed} />;
    }

    const host = render(
      <DirectionProvider dir="rtl">
        <Probe />
        <ScrollArea>
          <div>Content</div>
        </ScrollArea>
      </DirectionProvider>,
    );

    expect(observed).toBe("rtl");
    expect(host.querySelector('[data-slot="scroll-area"]')?.getAttribute("dir")).toBe("rtl");
  });
});

describe("Toaster RTL behavior", () => {
  it("defaults to dir='rtl' and bottom-left inside DirectionProvider dir='rtl'", async () => {
    const host = render(
      <DirectionProvider dir="rtl">
        <Toaster />
      </DirectionProvider>,
    );

    await act(async () => {
      toast("Hello RTL");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const list = host.querySelector<HTMLElement>("[data-sonner-toaster]");
    expect(list?.getAttribute("dir")).toBe("rtl");
    expect(list?.getAttribute("data-y-position")).toBe("bottom");
    expect(list?.getAttribute("data-x-position")).toBe("left");
  });

  it("defaults to dir='ltr' and bottom-right in LTR and honors explicit position overrides", async () => {
    const host = render(
      <DirectionProvider dir="ltr">
        <Toaster />
      </DirectionProvider>,
    );

    await act(async () => {
      toast("Hello LTR");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const list = host.querySelector<HTMLElement>("[data-sonner-toaster]");
    expect(list?.getAttribute("dir")).toBe("ltr");
    expect(list?.getAttribute("data-x-position")).toBe("right");

    render(
      <DirectionProvider dir="rtl">
        <Toaster position="top-center" />
      </DirectionProvider>,
    );
    const updated = host.querySelector<HTMLElement>("[data-sonner-toaster]");
    expect(updated?.getAttribute("dir")).toBe("rtl");
    expect(updated?.getAttribute("data-y-position")).toBe("top");
    expect(updated?.getAttribute("data-x-position")).toBe("center");
  });
});

describe("RTL primitives & strict LTR bidi isolation", () => {
  it("Kbd, KbdGroup, EditFileLineDeltaBadge, and UnifiedDiffCodeView stay dir='ltr'", () => {
    const host = render(
      <DirectionProvider dir="rtl">
        <div dir="rtl">
          <KbdGroup>
            <Kbd>Ctrl</Kbd>
            <Kbd>K</Kbd>
          </KbdGroup>
          <EditFileLineDeltaBadge delta={{ added: 12, removed: 3 }} />
          <UnifiedDiffCodeView
            lines={[
              {
                kind: "insert",
                newLineNumber: 1,
                content: "const x = 1;",
              },
            ]}
            highlightedLines={[[{ content: "const x = 1;", offset: 0 }]]}
            gutter="unified"
          />
        </div>
      </DirectionProvider>,
    );

    expect(host.querySelector('[data-slot="kbd-group"]')?.getAttribute("dir")).toBe("ltr");
    expect(host.querySelector('[data-slot="kbd"]')?.getAttribute("dir")).toBe("ltr");
    expect(
      Array.from(host.querySelectorAll("span")).find((text) => text.textContent === "+12 -3")
        ?.parentElement?.dir,
    ).toBe("ltr");
    expect(host.querySelector(".tool-call-diff")?.getAttribute("dir")).toBe("ltr");
  });

  it("Markdown code and preformatted blocks preserve LTR order in an RTL document", () => {
    const components = createMarkdownMessageComponents();
    const Code = components.code;
    const Pre = components.pre;

    const host = render(
      <DirectionProvider dir="rtl">
        <div>
          <Code>foo()</Code>
          <Pre>
            <code>bar()</code>
          </Pre>
        </div>
      </DirectionProvider>,
    );

    expect(host.querySelector("code")?.dir).toBe("ltr");
    expect(host.querySelector("pre")?.dir).toBe("ltr");
  });

  it("isolates technical chips and project paths while preserving the surrounding language direction", () => {
    const host = render(
      <div dir="rtl">
        <WorkspaceFileChip path="src/app.ts" />
        <SkillChip alias="/review" />
        <ElementChip
          attachment={{
            id: "e1",
            tagName: "button",
            outerHtml: "<button />",
            screenshotDataUrl: "",
            pageUrl: "http://127.0.0.1/",
          }}
        />
        <PrDiffChip
          attachment={{
            id: "p1",
            prUrl: "https://example.test/pr/1",
            filename: "src/index.ts",
            lineStart: 1,
            lineEnd: 5,
            diffText: "+a",
            status: "open",
          }}
        />
        <FileSnippetChip
          attachment={{
            id: "f1",
            filePath: "src/main.ts",
            lineStart: 10,
            lineEnd: 20,
            selectedText: "const a = 1;",
          }}
        />
        <WorkspaceDisplayLabel
          workspaceRoot="/repo/spirit"
          workspaceBinding="project"
          availableWorkspaces={[]}
        />
        <WorkspaceDisplayLabel
          workspaceRoot=""
          workspaceBinding="none"
          availableWorkspaces={[]}
          noWorkspaceLabel="No Workspace"
        />
      </div>,
    );

    const fileChipLabel = host.querySelector('[data-chip-kind="workspaceFile"] [data-chip-label]');
    expect(fileChipLabel?.getAttribute("dir")).toBe("ltr");
    expect(
      host.querySelector('[data-chip-kind="skill"] [data-chip-label]')?.getAttribute("dir"),
    ).toBe("ltr");
    expect(
      host.querySelector('[data-chip-kind="element"] [data-chip-label]')?.getAttribute("dir"),
    ).toBe("ltr");
    expect(
      host.querySelector('[data-chip-kind="prDiff"] [data-chip-label]')?.getAttribute("dir"),
    ).toBe("ltr");
    expect(
      host.querySelector('[data-chip-kind="fileSnippet"] [data-chip-label]')?.getAttribute("dir"),
    ).toBe("ltr");

    const projectLabel = Array.from(host.querySelectorAll("span")).find(
      (el) => el.textContent === "spirit",
    );
    const noWorkspaceLabel = Array.from(host.querySelectorAll("span")).find(
      (el) => el.textContent === "No Workspace",
    );
    expect(projectLabel?.getAttribute("dir")).toBe("ltr");
    expect(noWorkspaceLabel?.getAttribute("dir")).toBeNull();
  });
});

describe("Sidebar resizing in RTL", () => {
  it("ThreadSidebarShell reverses drag delta, keyboard ArrowLeft/ArrowRight, and cursor in RTL", () => {
    const onWidthChange = vi.fn();
    const onWidthCommit = vi.fn();

    const host = render(
      <DirectionProvider dir="rtl">
        <ThreadSidebarShell
          open
          widthPx={200}
          minWidthPx={200}
          maxWidthPx={420}
          onWidthChange={onWidthChange}
          onWidthCommit={onWidthCommit}
          resizeAriaLabel="Resize sidebar"
        >
          <div>Sidebar</div>
        </ThreadSidebarShell>
      </DirectionProvider>,
    );

    const separator = host.querySelector<HTMLElement>('[role="separator"]')!;
    expect(separator.style.cursor).toBe("w-resize");

    act(() => {
      separator.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    });
    expect(onWidthChange).toHaveBeenLastCalledWith(216);
    expect(onWidthCommit).toHaveBeenLastCalledWith(216);

    separator.setPointerCapture = vi.fn();
    separator.releasePointerCapture = vi.fn();
    act(() => {
      separator.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientX: 800 }));
      separator.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 750 }));
      separator.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, clientX: 750 }));
    });
    expect(onWidthChange).toHaveBeenLastCalledWith(250);
    expect(onWidthCommit).toHaveBeenLastCalledWith(250);
  });
});

describe("JS geometric RTL helpers", () => {
  it("DOM RTL helpers respect explicit dir='ltr' subtrees under <html dir='rtl'>", () => {
    document.documentElement.dir = "rtl";

    const host = render(
      <div dir="ltr">
        <ContextMenu>
          <ContextMenuTrigger>
            <div data-testid="ctx-ltr-target">Target</div>
          </ContextMenuTrigger>
        </ContextMenu>
      </div>,
    );
    const target = host.querySelector<HTMLElement>('[data-testid="ctx-ltr-target"]')!;
    target.getBoundingClientRect = () =>
      ({ left: 100, right: 300, top: 50, bottom: 80, width: 200, height: 30 }) as DOMRect;

    const observedX: number[] = [];
    target.addEventListener("contextmenu", (event) => {
      observedX.push((event as MouseEvent).clientX);
    });
    act(() => {
      target.dispatchEvent(
        new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true }),
      );
    });
    expect(observedX).toEqual([124]);

    const split = document.createElement("div");
    split.dir = "ltr";
    const panelShell = document.createElement("div");
    panelShell.id = "workspace-tools-panel-shell";
    const sep = document.createElement("div");
    sep.setAttribute("role", "separator");
    sep.setAttribute("aria-orientation", "vertical");
    const line = document.createElement("div");
    line.setAttribute("aria-hidden", "true");
    sep.appendChild(line);
    panelShell.appendChild(sep);
    split.appendChild(panelShell);
    document.body.appendChild(split);

    try {
      split.getBoundingClientRect = () =>
        ({ left: 0, right: 1000, top: 0, bottom: 600, width: 1000, height: 600 }) as DOMRect;
      line.getBoundingClientRect = () =>
        ({ left: 400, right: 401, top: 0, bottom: 600, width: 1, height: 600 }) as DOMRect;
      expect(getWorkspaceToolsShellDividerInsetBounds(split)).toEqual({ leftPx: 401, rightPx: 0 });
    } finally {
      split.remove();
    }
  });

  it("useWorkspaceToolsShellHorizontalDivider re-syncs insets on live LTR<->RTL direction switches", () => {
    const split = document.createElement("div");
    split.setAttribute("data-workspace-tools-split", "");
    const panelShell = document.createElement("div");
    panelShell.id = "workspace-tools-panel-shell";
    const sep = document.createElement("div");
    sep.setAttribute("role", "separator");
    sep.setAttribute("aria-orientation", "vertical");
    const line = document.createElement("div");
    line.setAttribute("aria-hidden", "true");
    sep.appendChild(line);
    panelShell.appendChild(sep);
    split.appendChild(panelShell);
    document.body.appendChild(split);

    split.getBoundingClientRect = () =>
      ({ left: 0, right: 1000, top: 0, bottom: 600, width: 1000, height: 600 }) as DOMRect;
    line.getBoundingClientRect = () =>
      ({ left: 400, right: 401, top: 0, bottom: 600, width: 1, height: 600 }) as DOMRect;

    const DIVIDER_ATTR = "data-test-live-dir-divider";
    function DividerProbe() {
      const anchorRef = useRef<HTMLDivElement>(null);
      useWorkspaceToolsShellHorizontalDivider(anchorRef, { dividerAttr: DIVIDER_ATTR });
      return (
        <div
          ref={(node) => {
            anchorRef.current = node;
            if (node) {
              const anchorRect = {
                left: 401,
                right: 1000,
                top: 0,
                bottom: 36,
                width: 599,
                height: 36,
              } as DOMRect;
              node.getBoundingClientRect = () => anchorRect;
              node.getClientRects = () => [anchorRect] as unknown as DOMRectList;
            }
          }}
        />
      );
    }

    try {
      split.dir = "ltr";
      render(
        <DirectionProvider dir="ltr">
          <DividerProbe />
        </DirectionProvider>,
      );
      const divider = split.querySelector<HTMLElement>(`[${DIVIDER_ATTR}]`)!;
      expect(divider).not.toBeNull();
      expect(divider.style.left).toBe("401px");
      expect(divider.style.right).toBe("0px");

      split.dir = "rtl";
      render(
        <DirectionProvider dir="rtl">
          <DividerProbe />
        </DirectionProvider>,
      );
      expect(divider.style.left).toBe("0px");
      expect(divider.style.right).toBe("600px");
    } finally {
      split.remove();
    }
  });

  it("SpiritStreamdownMarkdown preserves per-block and static dir='auto' on table ScrollArea", () => {
    const englishTable = "| Key | Value |\n| --- | --- |\n| a | 1 |";
    const arabicTable = "| المفتاح | القيمة |\n| --- | --- |\n| أ | 1 |";

    const staticHost = render(
      <DirectionProvider dir="rtl">
        <SpiritStreamdownMarkdown resolvedDark={false} content={englishTable} streaming={false} />
      </DirectionProvider>,
    );
    const staticTableScrollArea = staticHost
      .querySelector("table")
      ?.closest('[data-slot="scroll-area"]');
    expect(staticTableScrollArea?.getAttribute("dir")).toBe("ltr");

    render(
      <DirectionProvider dir="ltr">
        <SpiritStreamdownMarkdown resolvedDark={false} content={arabicTable} streaming={false} />
      </DirectionProvider>,
    );
    const staticRtlScrollArea = staticHost
      .querySelector("table")
      ?.closest('[data-slot="scroll-area"]');
    expect(staticRtlScrollArea?.getAttribute("dir")).toBe("rtl");

    const mixedStreaming = `مرحبا بالعالم\n\n${englishTable}\n\n${arabicTable}`;
    render(
      <DirectionProvider dir="rtl">
        <SpiritStreamdownMarkdown resolvedDark={false} content={mixedStreaming} streaming />
      </DirectionProvider>,
    );
    const tables = Array.from(staticHost.querySelectorAll("table"));
    expect(tables).toHaveLength(2);
    expect(tables[0]?.closest('[data-slot="scroll-area"]')?.getAttribute("dir")).toBe("ltr");
    expect(tables[1]?.closest('[data-slot="scroll-area"]')?.getAttribute("dir")).toBe("rtl");
  });

  it("SpiritStreamdownMarkdown streaming keeps blocks as direct siblings without display:contents wrappers while applying per-block dir", () => {
    const content = [
      "مرحبا بالعالم",
      "",
      "Second paragraph in English.",
      "",
      "## عنوان القسم",
      "",
      "- English item",
      "",
      "> اقتباس عربي",
      "",
      "Final paragraph.",
    ].join("\n");

    const host = render(
      <DirectionProvider dir="rtl">
        <SpiritStreamdownMarkdown resolvedDark={false} content={content} streaming />
      </DirectionProvider>,
    );

    const streamdownRoot = host.querySelector("[data-spirit-markdown-root]")?.firstElementChild;
    expect(streamdownRoot).not.toBeNull();

    const directChildren = Array.from(streamdownRoot!.children);
    expect(directChildren.map((el) => el.tagName)).toEqual([
      "P",
      "P",
      "H2",
      "UL",
      "BLOCKQUOTE",
      "P",
    ]);
    expect(directChildren.map((el) => el.getAttribute("dir"))).toEqual([
      "rtl",
      "ltr",
      "rtl",
      "ltr",
      "rtl",
      "ltr",
    ]);
    expect(directChildren.filter((el) => el.matches(":first-child"))).toHaveLength(1);
    expect(directChildren.filter((el) => el.matches(":last-child"))).toHaveLength(1);
  });

  it("ComposerRichInput commits RTL root-direction sync discretely without dropping subsequent user edits", async () => {
    let capturedEditor: LexicalEditor | null = null;
    function CaptureEditorPlugin() {
      const [editor] = useLexicalComposerContext();
      useEffect(() => {
        capturedEditor = editor;
      }, [editor]);
      return null;
    }

    const onSegmentsChange = vi.fn();
    const renderComposer = (segments: RichSegment[]) =>
      render(
        <DirectionProvider dir="rtl">
          <ComposerRichInput
            segments={segments}
            onSegmentsChange={onSegmentsChange}
            onElementAttachmentsChange={() => {}}
            extraPlugins={<CaptureEditorPlugin />}
          />
        </DirectionProvider>,
      );

    renderComposer([]);
    expect(capturedEditor).not.toBeNull();

    let rootDir: "ltr" | "rtl" | null = null;
    capturedEditor!.getEditorState().read(() => {
      rootDir = $getRoot().getDirection();
    });
    expect(rootDir).toBe("rtl");

    // Immediately after RTL sync, a user edit must not be swallowed by skipEditorSyncRef.
    await act(async () => {
      capturedEditor!.update(() => {
        const rootNode = $getRoot();
        rootNode.clear();
        const p = $createParagraphNode();
        p.append($createTextNode("hello"));
        rootNode.append(p);
      });
      await Promise.resolve();
    });
    expect(onSegmentsChange).toHaveBeenCalledWith([{ kind: "text", value: "hello" }]);

    onSegmentsChange.mockClear();
    renderComposer([{ kind: "text", value: "hello" }]);
    capturedEditor!.getEditorState().read(() => {
      rootDir = $getRoot().getDirection();
    });
    expect(rootDir).toBeNull();

    await act(async () => {
      capturedEditor!.update(() => {
        const rootNode = $getRoot();
        rootNode.clear();
        const p = $createParagraphNode();
        p.append($createTextNode("hello world"));
        rootNode.append(p);
      });
      await Promise.resolve();
    });
    expect(onSegmentsChange).toHaveBeenCalledWith([{ kind: "text", value: "hello world" }]);
  });

  it("getWorkspaceToolsShellDividerInsetBounds flips left/right insets in RTL", () => {
    const split = document.createElement("div");
    const panelShell = document.createElement("div");
    panelShell.id = "workspace-tools-panel-shell";
    const sep = document.createElement("div");
    sep.setAttribute("role", "separator");
    sep.setAttribute("aria-orientation", "vertical");
    const line = document.createElement("div");
    line.setAttribute("aria-hidden", "true");
    sep.appendChild(line);
    panelShell.appendChild(sep);
    split.appendChild(panelShell);
    document.body.appendChild(split);

    try {
      split.getBoundingClientRect = () =>
        ({ left: 0, right: 1000, top: 0, bottom: 600, width: 1000, height: 600 }) as DOMRect;
      line.getBoundingClientRect = () =>
        ({ left: 400, right: 401, top: 0, bottom: 600, width: 1, height: 600 }) as DOMRect;

      split.style.direction = "ltr";
      expect(getWorkspaceToolsShellDividerInsetBounds(split)).toEqual({ leftPx: 401, rightPx: 0 });

      split.style.direction = "rtl";
      expect(getWorkspaceToolsShellDividerInsetBounds(split)).toEqual({ leftPx: 0, rightPx: 600 });
    } finally {
      split.remove();
    }
  });

  it("junctionResizeCursor supports RTL grow='left'", () => {
    expect(junctionResizeCursor(0.2, 0.5, 0.2, 0.8, "right")).toBe("e-resize");
    expect(junctionResizeCursor(0.8, 0.5, 0.2, 0.8, "right")).toBe("w-resize");
    expect(junctionResizeCursor(0.2, 0.5, 0.2, 0.8, "left")).toBe("w-resize");
    expect(junctionResizeCursor(0.8, 0.5, 0.2, 0.8, "left")).toBe("e-resize");
  });

  it("ContextMenuTrigger Shift+F10 anchors from rect.right in RTL", () => {
    document.documentElement.dir = "rtl";
    const host = render(
      <ContextMenu>
        <ContextMenuTrigger>
          <div data-testid="ctx-target">Target</div>
        </ContextMenuTrigger>
      </ContextMenu>,
    );
    const target = host.querySelector<HTMLElement>('[data-testid="ctx-target"]')!;
    target.getBoundingClientRect = () =>
      ({ left: 100, right: 300, top: 50, bottom: 80, width: 200, height: 30 }) as DOMRect;

    const observedX: number[] = [];
    target.addEventListener("contextmenu", (event) => {
      observedX.push((event as MouseEvent).clientX);
    });

    act(() => {
      target.dispatchEvent(
        new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true }),
      );
    });
    expect(observedX).toEqual([276]);
  });
});
