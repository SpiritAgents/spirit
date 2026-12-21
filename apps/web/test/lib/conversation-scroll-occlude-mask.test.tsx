/** @vitest-environment jsdom */

import "../components/setup";

import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { TooltipProvider } from "@spiritagent/ui/tooltip";
import { ComposerDock } from "@/components/conversation/composer-dock";
import type { DesktopRuntime } from "@/hooks/useDesktopRuntime";
import {
  readElementTopBorderRadius,
  readElementUniformBorderRadius,
} from "@/lib/conversation-scroll-occlude-mask";
import { useComposerDockFixture } from "../components/composer-dock-fixture";
import { UiTestProviders } from "../components/ui-test-providers";

afterEach(() => {
  cleanup();
  document.documentElement.className = "";
  document.documentElement.removeAttribute("style");
});

function createRuntime(): DesktopRuntime {
  return {
    settings: {
      activeModel: { providerId: "test-provider", name: "Model" },
      theme: "system",
      uiLocale: "en-US",
      approvalLevel: "default",
    },
    pickerModels: [],
    pickerProviders: [],
    pickerProviderCatalog: [],
    providerInstancesLoaded: true,
    approvalGuidance: "",
    setApprovalGuidance: () => {},
    questionDrafts: {},
    updateQuestionDraft: () => {},
    busyAction: null,
    submitApproval: vi.fn(async () => {}),
    submitQuestions: vi.fn(async () => {}),
    skipQuestions: vi.fn(async () => {}),
    setActiveModel: () => {},
    setModelEffort: () => {},
    setModelMode: () => {},
    setModelThinkingEnabled: () => {},
    setModelServiceTier: () => {},
    setApprovalLevel: async () => {},
    abortConversation: async () => {},
    hostKind: "web",
    saveLocalImageAs: async () => {},
  } as unknown as DesktopRuntime;
}

describe("conversation-scroll-occlude-mask and ComposerDock mask syncing", () => {
  test("caches element border radii until element or root class/style changes", () => {
    const el = document.createElement("div");
    el.style.borderTopLeftRadius = "16px";
    el.style.borderTopRightRadius = "12px";
    document.body.appendChild(el);

    const origGcs = window.getComputedStyle.bind(window);
    let calls = 0;
    const spy = vi.spyOn(window, "getComputedStyle").mockImplementation((target, pseudo) => {
      if (target === el) calls += 1;
      return origGcs(target, pseudo);
    });

    try {
      expect(readElementUniformBorderRadius(el)).toBe(16);
      expect(readElementTopBorderRadius(el)).toBe(16);
      expect(readElementUniformBorderRadius(el)).toBe(16);
      expect(calls).toBe(1);

      el.style.borderTopLeftRadius = "20px";
      expect(readElementUniformBorderRadius(el)).toBe(20);
      expect(calls).toBe(2);

      document.documentElement.style.fontSize = "18px";
      expect(readElementUniformBorderRadius(el)).toBe(20);
      expect(calls).toBe(3);
    } finally {
      spy.mockRestore();
      el.remove();
    }
  });

  test("coalesces ResizeObserver syncs in rAF and toggles showScrollToBottom without tearing down observer or flashing undefined", () => {
    const viewport = document.createElement("div");
    Object.defineProperty(viewport, "clientWidth", { value: 800, configurable: true });
    Object.defineProperty(viewport, "clientHeight", { value: 600, configurable: true });
    viewport.getBoundingClientRect = () =>
      ({
        left: 0,
        top: 0,
        right: 800,
        bottom: 600,
        width: 800,
        height: 600,
        x: 0,
        y: 0,
        toJSON() {},
      }) as DOMRect;
    document.body.appendChild(viewport);

    let roConstructions = 0;
    const roCallbacks = new Set<ResizeObserverCallback>();
    const OrigRO = globalThis.ResizeObserver;
    class TrackingRO implements ResizeObserver {
      cb: ResizeObserverCallback;
      constructor(cb: ResizeObserverCallback) {
        roConstructions += 1;
        this.cb = cb;
        roCallbacks.add(cb);
      }
      observe() {}
      unobserve() {}
      disconnect() {
        roCallbacks.delete(this.cb);
      }
    }
    globalThis.ResizeObserver = TrackingRO;

    let rafQueue: FrameRequestCallback[] = [];
    const origRaf = window.requestAnimationFrame;
    const origCaf = window.cancelAnimationFrame;
    window.requestAnimationFrame = (cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    };
    window.cancelAnimationFrame = () => {};

    const maskStyles: Array<unknown> = [];
    const runtime = createRuntime();
    const getScrollViewport = () => viewport;
    const onMaskChange = (style: unknown) => {
      maskStyles.push(style);
    };

    function Harness({ showScrollToBottom }: { showScrollToBottom: boolean }) {
      const fixture = useComposerDockFixture({
        onScrollOccludeMaskStyleChange: onMaskChange,
      });
      return (
        <TooltipProvider>
          <UiTestProviders>
            <ComposerDock
              {...fixture}
              getScrollViewport={getScrollViewport}
              isEmptySession={false}
              activeSessionReadOnly={false}
              snapshot={null}
              runtime={runtime}
              continueBusy={false}
              useTranslucency={true}
              onOpenGitTab={() => {}}
              showScrollToBottom={showScrollToBottom}
            />
          </UiTestProviders>
        </TooltipProvider>
      );
    }

    try {
      const { rerender } = render(<Harness showScrollToBottom={false} />);
      expect(roConstructions).toBe(1);
      expect(maskStyles.length).toBe(1);
      maskStyles.length = 0;

      // Multiple ResizeObserver fires in the same frame coalesce to 1 rAF and skip unchanged geometry
      for (let i = 0; i < 5; i += 1) {
        for (const cb of Array.from(roCallbacks)) {
          cb([], {} as ResizeObserver);
        }
      }
      expect(rafQueue.length).toBe(1);
      const queued = rafQueue;
      rafQueue = [];
      for (const cb of queued) cb(0);
      expect(maskStyles.length).toBe(0);

      // Toggling showScrollToBottom must NOT recreate ResizeObserver or emit undefined mask flash
      rerender(<Harness showScrollToBottom={true} />);
      rerender(<Harness showScrollToBottom={false} />);
      expect(roConstructions).toBe(1);
      expect(maskStyles.includes(undefined)).toBe(false);
    } finally {
      window.requestAnimationFrame = origRaf;
      window.cancelAnimationFrame = origCaf;
      globalThis.ResizeObserver = OrigRO;
      viewport.remove();
    }
  });
});
