/** @vitest-environment jsdom */

import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { $createParagraphNode, $createTextNode, $getRoot, type LexicalEditor } from "lexical";
import { act, useEffect, useRef, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Breadcrumb, BreadcrumbList, BreadcrumbSeparator } from "./breadcrumb.js";
import { DesktopLayoutChromeBar } from "./chrome/desktop-layout-chrome-bar.js";
import {
  SidebarSectionCollapsible,
  WorkspaceSessionGroupShell,
} from "./chrome/thread-sidebar-primitives.js";
import { ThreadSidebarShell } from "./chrome/thread-sidebar-shell.js";
import { WorkspaceDisplayLabel } from "./chrome/workspace-display-label.js";
import { Command, CommandInput } from "./command.js";
import { ElementChip, FileSnippetChip, PrDiffChip } from "./composer/chips/attachment-chips.js";
import { ChipIcon, ChipLeadingSpacer, ChipShell } from "./composer/chips/chip-shell.js";
import { SkillChip } from "./composer/chips/skill-chip.js";
import { WorkspaceFileChip } from "./composer/chips/workspace-file-chip.js";
import { ComposerRichInput, type RichSegment } from "./composer/composer-rich-input.js";
import { measureAgentModeChipPlaceholderInsetStart } from "./composer/use-agent-mode-chip-placeholder.js";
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
import { Switch } from "./switch.js";
import { TooltipProvider } from "./tooltip.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

if (typeof window !== "undefined" && typeof window.matchMedia !== "function") {
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }) as MediaQueryList;
}

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

let container: HTMLDivElement | null = null;
let root: Root | null = null;

function render(element: ReactElement): HTMLDivElement {
  if (!container) {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  }
  act(() => {
    root?.render(element);
  });
  return container;
}

afterEach(() => {
  toast.dismiss();
  document.documentElement.removeAttribute("dir");
  if (root) {
    act(() => {
      root?.unmount();
    });
    root = null;
  }
  container?.remove();
  container = null;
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
  it("Switch thumb defines negative RTL checked translate classes", () => {
    const host = render(<Switch checked />);
    const thumb = host.querySelector<HTMLElement>('[data-slot="switch-thumb"]');
    expect(thumb?.className).toContain(
      "rtl:group-data-[size=default]/switch:data-checked:-translate-x-[13.6px]",
    );
    expect(thumb?.className).toContain(
      "rtl:group-data-[size=sm]/switch:data-checked:-translate-x-[10px]",
    );
  });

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
    expect(host.querySelector(".text-emerald-600")?.parentElement?.getAttribute("dir")).toBe("ltr");
    expect(host.querySelector(".tool-call-diff")?.getAttribute("dir")).toBe("ltr");
  });

  it("Markdown code/pre stay dir='ltr' while lists, blockquote, and th use logical classes", () => {
    const components = createMarkdownMessageComponents();
    const Ul = components.ul;
    const Blockquote = components.blockquote;
    const Th = components.th;
    const Code = components.code;
    const Pre = components.pre;

    const html = renderToStaticMarkup(
      <DirectionProvider dir="rtl">
        <div>
          <Ul>
            <li>Item</li>
          </Ul>
          <Blockquote>Quote</Blockquote>
          <table>
            <thead>
              <tr>
                <Th>Header</Th>
              </tr>
            </thead>
          </table>
          <Code>foo()</Code>
          <Pre>
            <code>bar()</code>
          </Pre>
        </div>
      </DirectionProvider>,
    );

    expect(html).toContain("ps-5");
    expect(html).toContain("border-s-2");
    expect(html).toContain("ps-3");
    expect(html).toContain("text-start");
    expect(html).toContain('<code dir="ltr"');
    expect(html).toContain('<pre dir="ltr"');
  });

  it("Technical chips and workspace project labels isolate with dir='ltr' and logical chip margins", () => {
    const host = render(
      <div dir="rtl">
        <WorkspaceFileChip path="src/app.ts" />
        <WorkspaceFileChip path="plan.md" isPlan planLabel="Plan" />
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
        <ChipShell>
          <ChipLeadingSpacer />
          <ChipIcon>
            <svg />
          </ChipIcon>
        </ChipShell>
      </div>,
    );

    const fileChipLabel = host.querySelector('[data-chip-kind="workspaceFile"] [data-chip-label]');
    expect(fileChipLabel?.getAttribute("dir")).toBe("ltr");
    const allFileChipLabels = host.querySelectorAll(
      '[data-chip-kind="workspaceFile"] [data-chip-label]',
    );
    expect(allFileChipLabels[1]?.getAttribute("dir")).toBeNull();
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

    const leadingSpacer = host.querySelector<HTMLElement>('[data-chip-leading-spacer="true"]');
    const iconSlot = host.querySelector<HTMLElement>('[data-chip-icon-slot="true"]');
    expect(leadingSpacer?.style.marginInlineStart).toContain("--chip-pad");
    expect(iconSlot?.style.marginInlineStart).toBe("calc(-1em - 4px)");
    expect(iconSlot?.style.marginInlineEnd).toBe("4px");
  });
});

describe("Directional icons & chrome RTL behavior", () => {
  it("mirrors Breadcrumb, Command back, Chrome sidebar icons, and rotates collapsible chevrons safely", () => {
    const html = renderToStaticMarkup(
      <TooltipProvider>
        <Breadcrumb>
          <BreadcrumbList>
            <BreadcrumbSeparator />
          </BreadcrumbList>
        </Breadcrumb>
        <Command>
          <CommandInput showBack onBack={() => {}} />
        </Command>
        <DesktopLayoutChromeBar
          toolbarAriaLabel="Toolbar"
          threadSidebarOpen
          onToggleThreadSidebar={() => {}}
          showWorkspaceToggle
          workspaceToolsOpen={false}
          onToggleWorkspaceTools={() => {}}
        />
        <SidebarSectionCollapsible label="Section" expanded={false} onOpenChange={() => {}}>
          <div>Body</div>
        </SidebarSectionCollapsible>
        <WorkspaceSessionGroupShell
          groupId="g1"
          label="Repo"
          rootPath="/repo"
          expanded
          onOpenChange={() => {}}
        >
          <div>Child</div>
        </WorkspaceSessionGroupShell>
      </TooltipProvider>,
    );

    expect(html).toContain("spirit-icon-chevron-right rtl:scale-x-[-1]");
    expect(html).toContain("spirit-icon-chevron-left size-4 rtl:scale-x-[-1]");
    expect(html).toContain("spirit-icon-sidebar-left size-3.5 rtl:scale-x-[-1]");
    expect(html).toContain("spirit-icon-sidebar-right-collapsed size-3.5 rtl:scale-x-[-1]");
    // Collapsed sidebar section chevron uses rtl:rotate-180 (not rtl:scale-x-[-1] + rotate-90)
    expect(html).toContain("rtl:rotate-180");
    // Expanded workspace group chevron uses rotate-90 without rtl:rotate-180 or rtl:scale-x-[-1]
    expect(html).not.toMatch(/rotate-90[^"]*rtl:scale-x-\[-1\]|rtl:scale-x-\[-1\][^"]*rotate-90/);
  });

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
    expect(separator.className).toContain("end-0");
    expect(separator.style.cursor).toBe("w-resize");

    // In RTL, ArrowLeft expands the right-docked sidebar; ArrowRight narrows it.
    act(() => {
      separator.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    });
    expect(onWidthChange).toHaveBeenLastCalledWith(216);
    expect(onWidthCommit).toHaveBeenLastCalledWith(216);

    // Dragging leftward (decreasing clientX) expands the right-docked sidebar.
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
  it("measureAgentModeChipPlaceholderInsetStart measures from shellRect.right and paddingRight in RTL", () => {
    const shell = document.createElement("div");
    const editor = document.createElement("div");
    editor.style.direction = "rtl";
    editor.style.paddingRight = "12px";
    const chip = document.createElement("span");
    chip.setAttribute("data-chip-kind", "plan");
    editor.appendChild(chip);
    shell.appendChild(editor);
    document.body.appendChild(shell);

    try {
      shell.getBoundingClientRect = () =>
        ({ left: 100, right: 500, top: 0, bottom: 40, width: 400, height: 40 }) as DOMRect;
      editor.getBoundingClientRect = () =>
        ({ left: 100, right: 500, top: 0, bottom: 40, width: 400, height: 40 }) as DOMRect;
      // In RTL, chip sits near the right edge (440..488 -> 12px from right, width 48 -> end at 60px from right).
      chip.getBoundingClientRect = () =>
        ({ left: 440, right: 488, top: 6, bottom: 26, width: 48, height: 20 }) as DOMRect;

      const measured = measureAgentModeChipPlaceholderInsetStart(shell, editor, [{ kind: "plan" }]);
      expect(measured.chipEndInShell).toBe(60);
      expect(measured.insetStart).toBe(60);
    } finally {
      shell.remove();
    }
  });

  it("measureAgentModeChipPlaceholderInsetStart rejects zero-rect and out-of-bounds carets in RTL", () => {
    const shell = document.createElement("div");
    const editor = document.createElement("div");
    editor.style.direction = "rtl";
    editor.style.paddingRight = "12px";
    const paragraph = document.createElement("p");
    const chipWrapper = document.createElement("span");
    const chip = document.createElement("span");
    chip.setAttribute("data-chip-kind", "plan");
    chipWrapper.appendChild(chip);
    const emptyText = document.createTextNode("");
    paragraph.append(chipWrapper, emptyText);
    editor.appendChild(paragraph);
    shell.appendChild(editor);
    document.body.appendChild(shell);

    const originalGetClientRects = Range.prototype.getClientRects;
    const originalGetBoundingClientRect = Range.prototype.getBoundingClientRect;
    const selection = window.getSelection();

    try {
      shell.getBoundingClientRect = () =>
        ({ left: 100, right: 500, top: 0, bottom: 40, width: 400, height: 40 }) as DOMRect;
      editor.getBoundingClientRect = () =>
        ({ left: 100, right: 500, top: 0, bottom: 40, width: 400, height: 40 }) as DOMRect;
      chip.getBoundingClientRect = () =>
        ({ left: 440, right: 488, top: 6, bottom: 26, width: 48, height: 20 }) as DOMRect;

      // Unmeasured collapsed caret (empty client rects + zero DOMRect) must NOT publish off-screen insetStart=500.
      Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
      Range.prototype.getBoundingClientRect = () =>
        ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 }) as DOMRect;

      const activeRange = document.createRange();
      activeRange.setStart(emptyText, 0);
      activeRange.collapse(true);
      selection?.removeAllRanges();
      selection?.addRange(activeRange);

      const zeroMeasured = measureAgentModeChipPlaceholderInsetStart(shell, editor, [
        { kind: "plan" },
        { kind: "text", value: "" },
      ]);
      expect(zeroMeasured.publishable).toBe(false);
      expect(zeroMeasured.source).toBe("chip-end-fallback");
      expect(zeroMeasured.insetStart).toBe(60);

      // Out-of-bounds caret past trailing edge (rect.right < shellRect.left -> insetStart > shellRect.width) is rejected.
      const outOfBoundsRect = {
        left: 50,
        right: 50,
        top: 8,
        bottom: 24,
        width: 0,
        height: 16,
      } as DOMRect;
      Range.prototype.getClientRects = () => [outOfBoundsRect] as unknown as DOMRectList;
      Range.prototype.getBoundingClientRect = () => outOfBoundsRect;

      const outOfBoundsMeasured = measureAgentModeChipPlaceholderInsetStart(shell, editor, [
        { kind: "plan" },
        { kind: "text", value: "" },
      ]);
      expect(outOfBoundsMeasured.publishable).toBe(false);
      expect(outOfBoundsMeasured.source).toBe("chip-end-fallback");

      // Valid measured RTL caret inside shell to the left of the chip is published.
      const validRect = {
        left: 432,
        right: 432,
        top: 8,
        bottom: 24,
        width: 0,
        height: 16,
      } as DOMRect;
      Range.prototype.getClientRects = () => [validRect] as unknown as DOMRectList;
      Range.prototype.getBoundingClientRect = () => validRect;

      const validMeasured = measureAgentModeChipPlaceholderInsetStart(shell, editor, [
        { kind: "plan" },
        { kind: "text", value: "" },
      ]);
      expect(validMeasured.publishable).toBe(true);
      expect(validMeasured.source).toBe("selection");
      expect(validMeasured.insetStart).toBe(68);
    } finally {
      selection?.removeAllRanges();
      Range.prototype.getClientRects = originalGetClientRects;
      Range.prototype.getBoundingClientRect = originalGetBoundingClientRect;
      shell.remove();
    }
  });

  it("DOM RTL helpers respect explicit dir='ltr' subtrees under <html dir='rtl'>", () => {
    document.documentElement.dir = "rtl";

    // 1. ContextMenuTrigger inside dir="ltr" anchors from rect.left + inset (124), not rect.right - inset (276).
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

    // 2. measureAgentModeChipPlaceholderInsetStart inside dir="ltr" measures from shellRect.left.
    const ltrIsland = document.createElement("div");
    ltrIsland.dir = "ltr";
    const shell = document.createElement("div");
    const editor = document.createElement("div");
    const chip = document.createElement("span");
    chip.setAttribute("data-chip-kind", "plan");
    editor.appendChild(chip);
    shell.appendChild(editor);
    ltrIsland.appendChild(shell);
    document.body.appendChild(ltrIsland);

    // 3. getWorkspaceToolsShellDividerInsetBounds on dir="ltr" split uses LTR leftPx.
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
      shell.getBoundingClientRect = () =>
        ({ left: 100, right: 500, top: 0, bottom: 40, width: 400, height: 40 }) as DOMRect;
      editor.getBoundingClientRect = () =>
        ({ left: 100, right: 500, top: 0, bottom: 40, width: 400, height: 40 }) as DOMRect;
      chip.getBoundingClientRect = () =>
        ({ left: 112, right: 160, top: 6, bottom: 26, width: 48, height: 20 }) as DOMRect;
      const measured = measureAgentModeChipPlaceholderInsetStart(shell, editor, [{ kind: "plan" }]);
      expect(measured.chipEndInShell).toBe(60);
      expect(measured.insetStart).toBe(60);

      split.getBoundingClientRect = () =>
        ({ left: 0, right: 1000, top: 0, bottom: 600, width: 1000, height: 600 }) as DOMRect;
      line.getBoundingClientRect = () =>
        ({ left: 400, right: 401, top: 0, bottom: 600, width: 1, height: 600 }) as DOMRect;
      expect(getWorkspaceToolsShellDividerInsetBounds(split)).toEqual({ leftPx: 401, rightPx: 0 });
    } finally {
      ltrIsland.remove();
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

      // Switch direction live without any resize event.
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

    // Static mode: English table inside an RTL app keeps dir="ltr" on ScrollArea.
    const staticHost = render(
      <DirectionProvider dir="rtl">
        <SpiritStreamdownMarkdown resolvedDark={false} content={englishTable} streaming={false} />
      </DirectionProvider>,
    );
    const staticTableScrollArea = staticHost
      .querySelector("table")
      ?.closest('[data-slot="scroll-area"]');
    expect(staticTableScrollArea?.getAttribute("dir")).toBe("ltr");

    // Static mode: Arabic table inside an LTR app gets dir="rtl" on ScrollArea.
    render(
      <DirectionProvider dir="ltr">
        <SpiritStreamdownMarkdown resolvedDark={false} content={arabicTable} streaming={false} />
      </DirectionProvider>,
    );
    const staticRtlScrollArea = staticHost
      .querySelector("table")
      ?.closest('[data-slot="scroll-area"]');
    expect(staticRtlScrollArea?.getAttribute("dir")).toBe("rtl");

    // Streaming mode: mixed Arabic paragraph + English table inside an RTL app keeps English table ScrollArea dir="ltr".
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

    // Direction sync committed synchronously during effect commit.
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

    // Transition preferRtlRootDirection true -> false by passing non-empty controlled segments;
    // root direction clears back to null synchronously and a follow-up edit is not dropped.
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

  it("theme.css uses logical button-group geometry and resets RTL letter-spacing", async () => {
    const fsSpecifier = "node:fs";
    const pathSpecifier = "node:path";
    const urlSpecifier = "node:url";
    const fsModule = (await import(/* @vite-ignore */ fsSpecifier)) as {
      readFileSync(path: string, encoding: "utf8"): string;
    };
    const pathModule = (await import(/* @vite-ignore */ pathSpecifier)) as {
      dirname(path: string): string;
      resolve(...paths: string[]): string;
    };
    const urlModule = (await import(/* @vite-ignore */ urlSpecifier)) as {
      fileURLToPath(url: string): string;
    };
    const css = fsModule.readFileSync(
      pathModule.resolve(pathModule.dirname(urlModule.fileURLToPath(import.meta.url)), "theme.css"),
      "utf8",
    );

    expect(css).toContain("border-start-start-radius: 0;");
    expect(css).toContain("border-inline-start-width: 0;");
    expect(css).toContain("inset-inline-end: -1px;");
    expect(css).toContain('[dir="rtl"]');
    expect(css).toContain("letter-spacing: 0;");
  });
});
