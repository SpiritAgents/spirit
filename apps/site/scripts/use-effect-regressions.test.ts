import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import React, { StrictMode, act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createServer, type Plugin, type ViteDevServer } from "vite";

const require = createRequire(import.meta.url);
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const siteRoot = path.resolve(scriptDir, "..");

type JsdomConstructor = new (
  html: string,
  options?: { url?: string },
) => {
  window: Window & typeof globalThis;
};

const { JSDOM } = require("jsdom") as { JSDOM: JsdomConstructor };

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
};

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

type MockTerminalInstance = {
  cols: number;
  rows: number;
  options: Record<string, unknown>;
  writes: string[];
  disposed: boolean;
  focused: boolean;
  onDataCallbacks: Array<(data: string) => void>;
};

type TestHooksGlobal = {
  IS_REACT_ACT_ENVIRONMENT?: boolean;
  __siteTestHighlight?: (code: string) => Promise<string>;
  __siteTestTerminals?: MockTerminalInstance[];
};

const hooksGlobal = globalThis as unknown as TestHooksGlobal;
hooksGlobal.IS_REACT_ACT_ENVIRONMENT = true;

function createTestVitePlugin(): Plugin {
  const virtualXtermId = "\0site-test:xterm";
  const virtualFitAddonId = "\0site-test:xterm-fit";
  const virtualCssId = "\0site-test:empty-css";
  const virtualNextLinkId = "\0site-test:next-link";
  const virtualHighlighterId = "\0site-test:highlighter";
  const virtualMarkdownId = "\0site-test:markdown";
  const virtualComposerId = "\0site-test:composer";

  return {
    name: "site-use-effect-regression-mocks",
    enforce: "pre",
    resolveId(source) {
      if (source.endsWith(".css")) {
        return virtualCssId;
      }
      if (source === "@xterm/xterm") {
        return virtualXtermId;
      }
      if (source === "@xterm/addon-fit") {
        return virtualFitAddonId;
      }
      if (source === "next/link" || source.endsWith("/next/link.js")) {
        return virtualNextLinkId;
      }
      if (source === "@spiritagent/ui/composer") {
        return virtualComposerId;
      }
      if (
        source === "@/lib/landing-code-completion-highlighter" ||
        source.endsWith("/lib/landing-code-completion-highlighter") ||
        source.endsWith("/lib/landing-code-completion-highlighter.ts")
      ) {
        return virtualHighlighterId;
      }
      if (
        source === "@/components/markdown-message" ||
        source.endsWith("/components/markdown-message") ||
        source.endsWith("/components/markdown-message.tsx")
      ) {
        return virtualMarkdownId;
      }
      return null;
    },
    load(id) {
      if (id === virtualCssId) {
        return "export default {};";
      }
      if (id === virtualNextLinkId) {
        return `
          import { createElement } from "react";
          export default function MockNextLink({ href, children, ...props }) {
            return createElement("a", { href, ...props }, children);
          }
        `;
      }
      if (id === virtualComposerId) {
        return `
          import { createElement } from "react";
          export function buildComposerLabels() {
            return {};
          }
          export function ComposerLabelsProvider({ children }) {
            return children;
          }
          export function segmentsToPlainText(segments) {
            return (segments ?? []).map((seg) => (seg.kind === "text" ? seg.value : "")).join("");
          }
          export function Doodle({ children, ...props }) {
            return createElement("div", { "data-spirit-surface": "doodle", ...props }, createElement("p", null, children));
          }
          export function ComposerSurface({ segments, onSegmentsChange, onSubmit, canSend }) {
            const value = segmentsToPlainText(segments);
            return createElement(
              "div",
              { "data-mock-composer": "true", "data-value": value },
              createElement(
                "button",
                {
                  type: "button",
                  "data-mock-composer-fill": "true",
                  onClick: () => onSegmentsChange([{ kind: "text", value: "Manual test prompt" }]),
                },
                "Fill",
              ),
              createElement(
                "button",
                {
                  type: "button",
                  "data-mock-composer-submit": "true",
                  disabled: !canSend,
                  onClick: () => onSubmit(),
                },
                "Send",
              ),
            );
          }
        `;
      }
      if (id === virtualMarkdownId) {
        return `
          import { createElement } from "react";
          export function MarkdownMessage({ content, className }) {
            return createElement("div", { className, "data-mock-markdown": "true" }, content);
          }
        `;
      }
      if (id === virtualHighlighterId) {
        return `
          export function highlightLandingTypeScript(code) {
            const hook = globalThis.__siteTestHighlight;
            if (hook) {
              return hook(code);
            }
            return Promise.resolve("<pre><code>" + code + "</code></pre>");
          }
          export function preloadLandingCodeHighlighter() {}
        `;
      }
      if (id === virtualFitAddonId) {
        return `
          export class FitAddon {
            fit() {}
          }
        `;
      }
      if (id === virtualXtermId) {
        return `
          export class Terminal {
            constructor(options = {}) {
              this.cols = 80;
              this.rows = 24;
              this.options = { ...options };
              this.writes = [];
              this.disposed = false;
              this.focused = false;
              this.onDataCallbacks = [];
              if (!globalThis.__siteTestTerminals) {
                globalThis.__siteTestTerminals = [];
              }
              globalThis.__siteTestTerminals.push(this);
            }
            loadAddon() {}
            open() {}
            write(data) {
              this.writes.push(String(data));
            }
            writeln(data) {
              this.writes.push(String(data) + "\\n");
            }
            clear() {}
            focus() {
              this.focused = true;
            }
            getSelection() {
              return "";
            }
            clearSelection() {}
            paste(text) {
              this.writes.push(String(text));
            }
            onData(cb) {
              this.onDataCallbacks.push(cb);
              return {
                dispose: () => {
                  const idx = this.onDataCallbacks.indexOf(cb);
                  if (idx >= 0) this.onDataCallbacks.splice(idx, 1);
                },
              };
            }
            dispose() {
              this.disposed = true;
            }
          }
        `;
      }
      return null;
    },
  };
}

type FakeTimerEntry = {
  id: number;
  kind: "timeout" | "interval";
  callback: () => void;
  delayMs: number;
  nextFireAt: number;
  cleared: boolean;
};

class ControlledClock {
  now = 0;
  private nextId = 1;
  private entries = new Map<number, FakeTimerEntry>();
  private nextRafId = 1;
  private rafQueue = new Map<number, (time: number) => void>();

  setTimeout = (callback: () => void, delayMs = 0): number => {
    const id = this.nextId++;
    this.entries.set(id, {
      id,
      kind: "timeout",
      callback,
      delayMs,
      nextFireAt: this.now + Math.max(0, delayMs),
      cleared: false,
    });
    return id;
  };

  clearTimeout = (id?: number): void => {
    if (id === undefined) return;
    const entry = this.entries.get(id);
    if (entry && entry.kind === "timeout") {
      entry.cleared = true;
      this.entries.delete(id);
    }
  };

  setInterval = (callback: () => void, delayMs = 0): number => {
    const id = this.nextId++;
    const normalized = Math.max(1, delayMs);
    this.entries.set(id, {
      id,
      kind: "interval",
      callback,
      delayMs: normalized,
      nextFireAt: this.now + normalized,
      cleared: false,
    });
    return id;
  };

  clearInterval = (id?: number): void => {
    if (id === undefined) return;
    const entry = this.entries.get(id);
    if (entry && entry.kind === "interval") {
      entry.cleared = true;
      this.entries.delete(id);
    }
  };

  requestAnimationFrame = (callback: (time: number) => void): number => {
    const id = this.nextRafId++;
    this.rafQueue.set(id, callback);
    return id;
  };

  cancelAnimationFrame = (id: number): void => {
    this.rafQueue.delete(id);
  };

  activeTimeouts(): FakeTimerEntry[] {
    return [...this.entries.values()].filter((entry) => entry.kind === "timeout");
  }

  activeIntervals(): FakeTimerEntry[] {
    return [...this.entries.values()].filter((entry) => entry.kind === "interval");
  }

  activeRafCount(): number {
    return this.rafQueue.size;
  }

  flushAnimationFrames(): void {
    const pending = [...this.rafQueue.entries()];
    this.rafQueue.clear();
    for (const [, cb] of pending) {
      cb(this.now);
    }
  }

  advanceBy(ms: number): void {
    const target = this.now + ms;
    while (true) {
      let earliest: FakeTimerEntry | null = null;
      for (const entry of this.entries.values()) {
        if (entry.nextFireAt <= target) {
          if (!earliest || entry.nextFireAt < earliest.nextFireAt) {
            earliest = entry;
          }
        }
      }
      if (!earliest) {
        this.now = target;
        return;
      }
      this.now = earliest.nextFireAt;
      if (earliest.kind === "timeout") {
        this.entries.delete(earliest.id);
      } else {
        earliest.nextFireAt = this.now + earliest.delayMs;
      }
      if (!earliest.cleared) {
        earliest.callback();
      }
    }
  }

  /**
   * Simulates browser background-tab interval throttling: advances and fires
   * pending timeouts until the target timeout count has fired (without firing intervals).
   */
  fireNextTimeout(): boolean {
    let earliest: FakeTimerEntry | null = null;
    for (const entry of this.entries.values()) {
      if (entry.kind === "timeout") {
        if (!earliest || entry.nextFireAt < earliest.nextFireAt) {
          earliest = entry;
        }
      }
    }
    if (!earliest) {
      return false;
    }
    this.now = earliest.nextFireAt;
    this.entries.delete(earliest.id);
    if (!earliest.cleared) {
      earliest.callback();
    }
    return true;
  }
}

type DomEnv = {
  window: Window & typeof globalThis;
  document: Document;
  clock: ControlledClock;
  setReducedMotion: (matches: boolean) => void;
  triggerAllInView: (isIntersecting: boolean) => void;
  cleanup: () => void;
};

function installDomEnv(options?: { reducedMotion?: boolean }): DomEnv {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "http://localhost/",
  });
  const win = dom.window;
  const clock = new ControlledClock();

  let reducedMotion = options?.reducedMotion ?? false;
  const mediaListeners = new Map<string, Set<() => void>>();

  const matchMedia = (query: string) => {
    const listeners = mediaListeners.get(query) ?? new Set<() => void>();
    mediaListeners.set(query, listeners);
    const mql = {
      media: query,
      get matches() {
        if (query === "(prefers-reduced-motion: reduce)") {
          return reducedMotion;
        }
        return false;
      },
      onchange: null,
      addEventListener: (_type: string, listener: () => void) => {
        listeners.add(listener);
      },
      removeEventListener: (_type: string, listener: () => void) => {
        listeners.delete(listener);
      },
      addListener: (listener: () => void) => {
        listeners.add(listener);
      },
      removeListener: (listener: () => void) => {
        listeners.delete(listener);
      },
      dispatchEvent: () => true,
    };
    return mql as unknown as MediaQueryList;
  };

  const ioCallbacks: Array<{
    callback: IntersectionObserverCallback;
    targets: Set<Element>;
  }> = [];

  class MockIntersectionObserver {
    private record: { callback: IntersectionObserverCallback; targets: Set<Element> };
    constructor(callback: IntersectionObserverCallback) {
      this.record = { callback, targets: new Set() };
      ioCallbacks.push(this.record);
    }
    observe(target: Element) {
      this.record.targets.add(target);
    }
    unobserve(target: Element) {
      this.record.targets.delete(target);
    }
    disconnect() {
      this.record.targets.clear();
    }
    takeRecords() {
      return [];
    }
  }

  class MockResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }

  Object.defineProperty(win, "matchMedia", { value: matchMedia, configurable: true });
  Object.defineProperty(win, "setTimeout", { value: clock.setTimeout, configurable: true });
  Object.defineProperty(win, "clearTimeout", { value: clock.clearTimeout, configurable: true });
  Object.defineProperty(win, "setInterval", { value: clock.setInterval, configurable: true });
  Object.defineProperty(win, "clearInterval", { value: clock.clearInterval, configurable: true });
  Object.defineProperty(win, "requestAnimationFrame", {
    value: clock.requestAnimationFrame,
    configurable: true,
  });
  Object.defineProperty(win, "cancelAnimationFrame", {
    value: clock.cancelAnimationFrame,
    configurable: true,
  });
  Object.defineProperty(win, "ResizeObserver", { value: MockResizeObserver, configurable: true });
  Object.defineProperty(win, "IntersectionObserver", {
    value: MockIntersectionObserver,
    configurable: true,
  });

  // Ensure Range.getBoundingClientRect exists in jsdom for LandingEditorCodePane layout measurement.
  if (win.Range && !win.Range.prototype.getBoundingClientRect) {
    win.Range.prototype.getBoundingClientRect = () =>
      ({
        top: 0,
        left: 0,
        right: 0,
        bottom: 14,
        width: 0,
        height: 14,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect;
  }

  const globalsToRestore: Array<[string, PropertyDescriptor | undefined]> = [];
  const assignGlobal = (key: string, value: unknown) => {
    globalsToRestore.push([key, Object.getOwnPropertyDescriptor(globalThis, key)]);
    Object.defineProperty(globalThis, key, {
      value,
      configurable: true,
      writable: true,
    });
  };

  assignGlobal("window", win);
  assignGlobal("self", win);
  assignGlobal("document", win.document);
  assignGlobal("navigator", win.navigator);
  assignGlobal("Image", win.Image);
  assignGlobal("HTMLElement", win.HTMLElement);
  assignGlobal("HTMLDivElement", win.HTMLDivElement);
  assignGlobal("HTMLButtonElement", win.HTMLButtonElement);
  assignGlobal("Element", win.Element);
  assignGlobal("Node", win.Node);
  assignGlobal("NodeFilter", win.NodeFilter);
  assignGlobal("Event", win.Event);
  assignGlobal("CustomEvent", win.CustomEvent);
  assignGlobal("KeyboardEvent", win.KeyboardEvent);
  assignGlobal("MouseEvent", win.MouseEvent);
  assignGlobal("MutationObserver", win.MutationObserver);
  assignGlobal("ResizeObserver", MockResizeObserver);
  assignGlobal("IntersectionObserver", MockIntersectionObserver);
  assignGlobal("getComputedStyle", win.getComputedStyle.bind(win));
  assignGlobal("requestAnimationFrame", clock.requestAnimationFrame);
  assignGlobal("cancelAnimationFrame", clock.cancelAnimationFrame);
  assignGlobal("matchMedia", matchMedia);

  const setReducedMotion = (next: boolean) => {
    reducedMotion = next;
    const listeners = mediaListeners.get("(prefers-reduced-motion: reduce)");
    if (listeners) {
      for (const listener of listeners) {
        listener();
      }
    }
  };

  const triggerAllInView = (isIntersecting: boolean) => {
    for (const record of ioCallbacks) {
      if (record.targets.size === 0) continue;
      const entries = [...record.targets].map(
        (target) =>
          ({
            target,
            isIntersecting,
            intersectionRatio: isIntersecting ? 1 : 0,
          }) as IntersectionObserverEntry,
      );
      record.callback(entries, {} as IntersectionObserver);
    }
  };

  const cleanup = () => {
    for (let i = globalsToRestore.length - 1; i >= 0; i -= 1) {
      const [key, descriptor] = globalsToRestore[i]!;
      if (descriptor) {
        Object.defineProperty(globalThis, key, descriptor);
      } else {
        delete (globalThis as Record<string, unknown>)[key];
      }
    }
    win.close();
  };

  return {
    window: win,
    document: win.document,
    clock,
    setReducedMotion,
    triggerAllInView,
    cleanup,
  };
}

let viteServer: ViteDevServer;
let LocaleProvider: React.ComponentType<{ locale: string; children: ReactNode }>;
let TooltipProvider: React.ComponentType<{ children: ReactNode }>;
let DesktopConversationPreview: React.ComponentType<Record<string, unknown>>;
let DesktopModelsPreview: React.ComponentType<Record<string, unknown>>;
let LandingEditorCodePane: React.ComponentType<Record<string, unknown>>;
let LandingMultiModelReviewDemo: React.ComponentType;
let LandingToolCardsDemo: React.ComponentType<Record<string, unknown>>;
let SiteCompactMega: React.ComponentType<Record<string, unknown>>;
let WorkspaceFilesPanel: React.ComponentType<Record<string, unknown>>;
let WorkspaceTerminalTab: React.ComponentType<Record<string, unknown>>;
let BrowserElementPickerOverlay: React.ComponentType<Record<string, unknown>>;
let COMPLETION_DEMO_BASE: string;
let FULL_COMPLETION_TEXT: string;
let RESET_TAIL_TEXT: string;
let DOCS_MOBILE_MEGA_OPEN_EVENT: string;
let DOCS_MOBILE_MEGA_CLOSE_EVENT: string;

test.before(async () => {
  viteServer = await createServer({
    root: siteRoot,
    configFile: false,
    logLevel: "error",
    server: { middlewareMode: true, ws: false },
    appType: "custom",
    resolve: {
      alias: {
        "@": path.join(siteRoot, "src"),
      },
    },
    ssr: {
      noExternal: [/^@spiritagent\//, "@xterm/xterm", "@xterm/addon-fit", /^next\//],
    },
    plugins: [createTestVitePlugin()],
  });

  const [
    i18nMod,
    tooltipMod,
    convMod,
    modelsMod,
    editorPaneMod,
    completionScriptMod,
    reviewDemoMod,
    toolCardsMod,
    compactMegaMod,
    layoutMod,
    filesPanelMod,
    terminalTabMod,
    pickerOverlayMod,
  ] = await Promise.all([
    viteServer.ssrLoadModule("/src/i18n/provider.tsx"),
    viteServer.ssrLoadModule("@spiritagent/ui/tooltip"),
    viteServer.ssrLoadModule("/src/components/desktop-conversation-preview.tsx"),
    viteServer.ssrLoadModule("/src/components/desktop-models-preview.tsx"),
    viteServer.ssrLoadModule("/src/components/landing-editor-code-pane.tsx"),
    viteServer.ssrLoadModule("/src/lib/landing-code-completion-demo-script.ts"),
    viteServer.ssrLoadModule("/src/components/landing-multi-model-review-demo.tsx"),
    viteServer.ssrLoadModule("/src/components/landing-tool-cards-demo.tsx"),
    viteServer.ssrLoadModule("/src/components/site-compact-mega.tsx"),
    viteServer.ssrLoadModule("/src/lib/site-layout.ts"),
    viteServer.ssrLoadModule("/src/components/workspace-files-panel.tsx"),
    viteServer.ssrLoadModule("/src/components/workspace-terminal-tab.tsx"),
    viteServer.ssrLoadModule("/src/components/browser-element-picker-overlay.tsx"),
  ]);

  LocaleProvider = i18nMod.LocaleProvider;
  TooltipProvider = tooltipMod.TooltipProvider;
  DesktopConversationPreview = convMod.DesktopConversationPreview;
  DesktopModelsPreview = modelsMod.DesktopModelsPreview;
  LandingEditorCodePane = editorPaneMod.LandingEditorCodePane;
  COMPLETION_DEMO_BASE = completionScriptMod.COMPLETION_DEMO_BASE;
  FULL_COMPLETION_TEXT = completionScriptMod.buildCompletionDemoSolidText(
    completionScriptMod.COMPLETION_DEMO_STEPS.length,
  );
  RESET_TAIL_TEXT = FULL_COMPLETION_TEXT.slice(COMPLETION_DEMO_BASE.length);
  LandingMultiModelReviewDemo = reviewDemoMod.LandingMultiModelReviewDemo;
  LandingToolCardsDemo = toolCardsMod.LandingToolCardsDemo;
  SiteCompactMega = compactMegaMod.SiteCompactMega;
  DOCS_MOBILE_MEGA_OPEN_EVENT = layoutMod.DOCS_MOBILE_MEGA_OPEN_EVENT;
  DOCS_MOBILE_MEGA_CLOSE_EVENT = layoutMod.DOCS_MOBILE_MEGA_CLOSE_EVENT;
  WorkspaceFilesPanel = filesPanelMod.WorkspaceFilesPanel;
  WorkspaceTerminalTab = terminalTabMod.WorkspaceTerminalTab;
  BrowserElementPickerOverlay = pickerOverlayMod.BrowserElementPickerOverlay;
});

test.after(async () => {
  await viteServer?.close();
});

function mountWithLocale(
  container: HTMLElement,
  element: ReactNode,
  options?: { strict?: boolean; locale?: string },
): { root: Root; rerender: (next: ReactNode, nextLocale?: string) => void; unmount: () => void } {
  const root = createRoot(container);
  const wrap = (node: ReactNode, locale = options?.locale ?? "en-US") => {
    const localized = createElement(LocaleProvider, { locale, children: node });
    return options?.strict ? createElement(StrictMode, null, localized) : localized;
  };
  act(() => {
    root.render(wrap(element));
  });
  return {
    root,
    rerender: (next: ReactNode, nextLocale?: string) => {
      act(() => {
        root.render(wrap(next, nextLocale ?? options?.locale ?? "en-US"));
      });
    },
    unmount: () => {
      act(() => {
        root.unmount();
      });
    },
  };
}

// Bug #6: desktop-conversation-preview.tsx:591
test("DesktopConversationPreview renders static snapshots without flicker and cleans up all early-return branches on unmount", async () => {
  const env = installDomEnv({ reducedMotion: true });
  try {
    const container = env.document.createElement("div");
    env.document.body.appendChild(container);

    let planRevealCalls = 0;
    let toolsOpenCalls = 0;
    let designStateCalls = 0;
    let planResetCalls = 0;

    const baseProps = {
      workspaceRoot: "/work/project",
      availableWorkspaces: [{ label: "project", path: "/work/project" }],
      models: [
        {
          name: "Model A",
          providerId: "provider-a",
          ref: { providerId: "provider-a", name: "Model A" },
        },
      ],
      activeModel: "Model A",
      planMode: false,
      onSelectWorkspace: () => {},
      onAddWorkspace: () => {},
      onModelSelect: () => {},
      onPlanModeChange: () => {},
      onPlanReveal: () => {
        planRevealCalls += 1;
      },
      onPlanContentUpdate: () => {},
      onPlanReset: () => {
        planResetCalls += 1;
      },
      onWorkspaceToolsOpen: () => {
        toolsOpenCalls += 1;
      },
      onWorkspaceToolsClose: () => {},
      onDesignModeStateChange: () => {
        designStateCalls += 1;
      },
      onDesignModeReset: () => {},
    };

    // 1) demoStaticSnapshot="defaultEnd": static messages render synchronously on mount without microtask delay.
    let mounted: ReturnType<typeof mountWithLocale> | null = null;
    try {
      mounted = mountWithLocale(
        container,
        createElement(
          TooltipProvider,
          null,
          createElement(DesktopConversationPreview, {
            ...baseProps,
            demoStaticSnapshot: "defaultEnd",
            demoPlaybackActive: false,
          }),
        ),
      );

      const staticRows = container.querySelectorAll('[data-spirit-surface="message-row"]');
      assert.equal(staticRows.length, 4, "defaultEnd snapshot must render immediately on mount");

      // Trigger a manual submission while in defaultEnd static mode and verify the 220ms
      // manualResponseTimerRef is scheduled, then cleared on unmount / mode exit.
      const fillButton = container.querySelector<HTMLButtonElement>("[data-mock-composer-fill]");
      assert.ok(fillButton, "mock composer fill trigger should be rendered");
      act(() => {
        fillButton.click();
      });
      const submitButton = container.querySelector<HTMLButtonElement>("[data-mock-composer-submit]");
      assert.ok(submitButton && !submitButton.disabled, "submit button should be enabled");
      act(() => {
        submitButton.click();
      });
      const manualTimers = env.clock.activeTimeouts().filter((entry) => entry.delayMs === 220);
      assert.equal(
        manualTimers.length,
        1,
        "manual submit should schedule the 220ms assistant response timer",
      );

      // 2) Switch to prefersReducedMotion + agentPlan: switching out of static mode must clean up
      // the pending manual timer and render final snapshot synchronously.
      mounted.rerender(
        createElement(
          TooltipProvider,
          null,
          createElement(DesktopConversationPreview, {
            ...baseProps,
            demoVariant: "agentPlan",
            demoPlaybackActive: true,
          }),
        ),
      );
      assert.equal(
        manualTimers[0]!.cleared,
        true,
        "early-return defaultEnd cleanup must cancel pending manualResponseTimerRef",
      );
      assert.equal(
        container.querySelectorAll('[data-spirit-surface="message-row"]').length,
        5,
        "reduced-motion agentPlan snapshot must render immediately",
      );
      const revealsBeforeUnmount = planRevealCalls;
      const toolsBeforeUnmount = toolsOpenCalls;

      // 3) Switch to paused (!demoPlaybackActive), submit manually again, then unmount before
      // any timer or microtask runs: verify cleanup cancels manual timer and no stray callbacks fire.
      mounted.rerender(
        createElement(
          TooltipProvider,
          null,
          createElement(DesktopConversationPreview, {
            ...baseProps,
            demoVariant: "designMode",
            demoPlaybackActive: false,
          }),
        ),
      );
      const pausedFill = container.querySelector<HTMLButtonElement>("[data-mock-composer-fill]");
      assert.ok(pausedFill);
      act(() => {
        pausedFill.click();
      });
      const pausedSubmit = container.querySelector<HTMLButtonElement>("[data-mock-composer-submit]");
      assert.ok(pausedSubmit && !pausedSubmit.disabled);
      act(() => {
        pausedSubmit.click();
      });
      const pausedManualTimers = env.clock.activeTimeouts().filter((entry) => entry.delayMs === 220);
      assert.equal(pausedManualTimers.length, 1);

      const designBeforeUnmount = designStateCalls;
      const resetsBeforeUnmount = planResetCalls;

      mounted.unmount();
      mounted = null;
      await Promise.resolve();
      await Promise.resolve();

      assert.equal(
        pausedManualTimers[0]!.cleared,
        true,
        "early-return paused branch cleanup must cancel manualResponseTimerRef on unmount",
      );
      assert.equal(planRevealCalls, revealsBeforeUnmount);
      assert.equal(toolsOpenCalls, toolsBeforeUnmount);
      assert.equal(designStateCalls, designBeforeUnmount);
      assert.equal(planResetCalls, resetsBeforeUnmount);
    } finally {
      mounted?.unmount();
    }
  } finally {
    env.cleanup();
  }
});

// Bug #8: desktop-models-preview.tsx:263
test("DesktopModelsPreview closes demo-owned dialog under StrictMode when autoDemoAllowed turns false and preserves user-owned dialogs", () => {
  const env = installDomEnv({ reducedMotion: false });
  try {
    const dialogHost = env.document.createElement("div");
    const container = env.document.createElement("div");
    env.document.body.appendChild(dialogHost);
    env.document.body.appendChild(container);

    const mounted = mountWithLocale(
      container,
      createElement(DesktopModelsPreview, {
        dialogContainer: dialogHost,
        demoPlaybackActive: true,
      }),
      { strict: true },
    );

    // Advance past DEMO_START_DELAY_MS (1100) + DEMO_PICKER_OPEN_MS (850) so demo opens provider dialog.
    act(() => {
      env.clock.advanceBy(2100);
    });
    assert.ok(
      dialogHost.querySelector('[data-slot="window-dialog-content"][data-state="open"]'),
      "auto-demo should have opened the provider picker dialog",
    );

    // Turn demoPlaybackActive off under StrictMode without flushing rAF first:
    // the demo-owned dialog must transition to closed immediately and not get stuck open.
    mounted.rerender(
      createElement(DesktopModelsPreview, {
        dialogContainer: dialogHost,
        demoPlaybackActive: false,
      }),
    );
    assert.equal(
      dialogHost.querySelector('[data-slot="window-dialog-content"][data-state="open"]'),
      null,
      "demo-owned dialog must close even under StrictMode double-effect",
    );

    // Re-enable demo, wait for dialog to open, then let user take over by clicking a provider row.
    mounted.rerender(
      createElement(DesktopModelsPreview, {
        dialogContainer: dialogHost,
        demoPlaybackActive: true,
      }),
    );
    act(() => {
      env.clock.advanceBy(2100);
    });
    assert.ok(dialogHost.querySelector('[data-slot="window-dialog-content"][data-state="open"]'));

    const providerButtons = [...dialogHost.querySelectorAll("button")].filter(
      (btn) => !btn.querySelector("span.sr-only"),
    );
    const providerRowButton = providerButtons[0];
    assert.ok(providerRowButton, "provider picker row button should be rendered");
    act(() => {
      providerRowButton.click();
    });

    // Now disable demoPlaybackActive: user took ownership so the dialog must remain open.
    mounted.rerender(
      createElement(DesktopModelsPreview, {
        dialogContainer: dialogHost,
        demoPlaybackActive: false,
      }),
    );
    assert.ok(
      dialogHost.querySelector('[data-slot="window-dialog-content"][data-state="open"]'),
      "user-owned dialog must stay open when auto-demo disables",
    );

    mounted.unmount();
    assert.equal(env.clock.activeTimeouts().length, 0);
  } finally {
    env.cleanup();
  }
});

// Bugs #13 & #14: landing-editor-code-pane.tsx:148 and :182
test("LandingEditorCodePane survives StrictMode double-mount and out-of-order async highlight races for resetTail, before, and after", async () => {
  const env = installDomEnv();
  const pendingByText = new Map<string, Array<Deferred<string>>>();

  hooksGlobal.__siteTestHighlight = (code: string) => {
    const deferred = createDeferred<string>();
    const list = pendingByText.get(code) ?? [];
    list.push(deferred);
    pendingByText.set(code, list);
    return deferred.promise;
  };

  try {
    const container = env.document.createElement("div");
    env.document.body.appendChild(container);

    // Mount under StrictMode at full completion text so both beforeHighlightText and RESET_TAIL_TEXT highlight.
    const mounted = mountWithLocale(
      container,
      createElement(LandingEditorCodePane, {
        active: true,
        solidText: FULL_COMPLETION_TEXT,
        ghostText: null,
        resetFading: false,
      }),
      { strict: true },
    );

    const beforePending = pendingByText.get(FULL_COMPLETION_TEXT) ?? [];
    const resetTailPending = pendingByText.get(RESET_TAIL_TEXT) ?? [];
    assert.equal(
      beforePending.length,
      2,
      "StrictMode should invoke before-text highlight twice without a stale pre-written ref blocking the second run",
    );
    assert.equal(
      resetTailPending.length,
      2,
      "StrictMode should invoke reset-tail highlight twice without a stale pre-written ref blocking the second run",
    );

    // Resolve the second (live) promises first, then the first (cancelled) promises with stale content.
    await act(async () => {
      beforePending[1]!.resolve("<pre><code><span>LIVE_BEFORE</span></code></pre>");
      resetTailPending[1]!.resolve("<pre><code><span>LIVE_RESET_TAIL</span></code></pre>");
      await Promise.resolve();
    });
    await act(async () => {
      beforePending[0]!.resolve("<pre><code><span>STALE_BEFORE</span></code></pre>");
      resetTailPending[0]!.resolve("<pre><code><span>STALE_RESET_TAIL</span></code></pre>");
      await Promise.resolve();
    });

    assert.equal(
      container.querySelector('[data-code-part="before"]')?.innerHTML,
      "<span>LIVE_BEFORE</span>",
    );

    // Enter resetFading: reset-tail should display the live highlighted HTML (never empty).
    mounted.rerender(
      createElement(LandingEditorCodePane, {
        active: true,
        solidText: FULL_COMPLETION_TEXT,
        ghostText: null,
        resetFading: true,
      }),
    );
    assert.equal(
      container.querySelector('[data-code-part="reset-tail"]')?.innerHTML,
      "<span>LIVE_RESET_TAIL</span>",
    );

    // Independent before/after race: changing ghostText while beforeHighlightText is highlighting
    // must not cancel or drop the beforeHighlightText result, and out-of-order afterText resolves safely.
    pendingByText.clear();
    const customBeforeText = `${COMPLETION_DEMO_BASE}\nconst step = 1;`;
    mounted.rerender(
      createElement(LandingEditorCodePane, {
        active: true,
        solidText: customBeforeText,
        ghostText: "GHOST_ONE",
        resetFading: false,
      }),
    );
    const baseJobs = pendingByText.get(customBeforeText) ?? [];
    const ghostOneJobs = pendingByText.get("GHOST_ONE") ?? [];
    assert.ok(baseJobs.length >= 1);
    assert.ok(ghostOneJobs.length >= 1);

    // Switch ghostText before baseJobs resolves; baseJobs must remain alive because effects are independent.
    mounted.rerender(
      createElement(LandingEditorCodePane, {
        active: true,
        solidText: customBeforeText,
        ghostText: "GHOST_TWO",
        resetFading: false,
      }),
    );
    const ghostTwoJobs = pendingByText.get("GHOST_TWO") ?? [];
    assert.ok(ghostTwoJobs.length >= 1);

    await act(async () => {
      baseJobs.at(-1)!.resolve("<pre><code><span>BASE_LIVE</span></code></pre>");
      ghostTwoJobs.at(-1)!.resolve("<pre><code><span>GHOST_TWO_LIVE</span></code></pre>");
      await Promise.resolve();
    });
    // Now resolve the stale GHOST_ONE late — it must NOT overwrite GHOST_TWO_LIVE.
    await act(async () => {
      ghostOneJobs.at(-1)!.resolve("<pre><code><span>GHOST_ONE_STALE</span></code></pre>");
      await Promise.resolve();
    });

    assert.equal(
      container.querySelector('[data-code-part="before"]')?.innerHTML,
      "<span>BASE_LIVE</span>",
    );
    assert.equal(
      container.querySelector('[data-code-part="after"]')?.innerHTML,
      "<span>GHOST_TWO_LIVE</span>",
    );

    mounted.unmount();
  } finally {
    delete hooksGlobal.__siteTestHighlight;
    env.cleanup();
  }
});

test("LandingMultiModelReviewDemo runs repairs after triage and reports findings before resolution", () => {
  const env = installDomEnv({ reducedMotion: false });
  try {
    const container = env.document.createElement("div");
    env.document.body.appendChild(container);
    const mounted = mountWithLocale(container, createElement(LandingMultiModelReviewDemo), {
      strict: true,
    });
    const visibleText = () => {
      const snapshot = container.cloneNode(true) as HTMLElement;
      snapshot.querySelectorAll('[aria-hidden="true"], .invisible').forEach((node) => node.remove());
      return snapshot.textContent;
    };
    const advanceTo = (ms: number) => act(() => env.clock.advanceBy(ms - env.clock.now));

    act(() => env.triggerAllInView(true));
    advanceTo(1000);
    assert.equal(container.querySelectorAll(".spirit-thinking-shimmer-text").length, 3);
    assert.doesNotMatch(visibleText(), /Claude Opus|P0/);
    advanceTo(2800);
    assert.match(visibleText(), /Triaging findings/);
    assert.doesNotMatch(visibleText(), /Claude Opus|P0/);
    advanceTo(3300);
    assert.match(visibleText(), /Triaged 4 findings.*3 confirmed, 1 dropped/);
    assert.doesNotMatch(visibleText(), /Claude Opus|P0/);
    advanceTo(3800);
    assert.match(visibleText(), /Fix 3 confirmed issues.*Claude Opus 5\.5.*High/);
    assert.doesNotMatch(visibleText(), /P0|P1/);
    advanceTo(5000);
    assert.equal(container.querySelector(".spirit-thinking-shimmer-text"), null);
    assert.match(visibleText(), /P0.*P1.*P1/);
    assert.doesNotMatch(visibleText(), /All 3 issues are fixed/);
    advanceTo(5600);
    assert.match(visibleText(), /All 3 issues are fixed/);
    advanceTo(11_000);
    assert.doesNotMatch(visibleText(), /Claude Opus|P0|All 3 issues are fixed/);

    act(() => env.setReducedMotion(true));
    assert.match(visibleText(), /Claude Opus.*P0.*P1.*P1.*All 3 issues are fixed/);
    assert.equal(env.clock.activeTimeouts().length, 0);
    mounted.unmount();
  } finally {
    env.cleanup();
  }
});

// Bug #15: landing-tool-cards-demo.tsx:54
test("LandingToolCardsDemo clears prior stream intervals and timeouts on loop restart and unmount", () => {
  const env = installDomEnv({ reducedMotion: false });
  try {
    const container = env.document.createElement("div");
    env.document.body.appendChild(container);

    const mounted = mountWithLocale(container, createElement(LandingToolCardsDemo, {}), {
      strict: true,
    });

    act(() => {
      env.triggerAllInView(true);
    });

    // Advance until assistant streaming starts (an active setInterval exists).
    let streamStarted = false;
    for (let step = 0; step < 30; step += 1) {
      act(() => {
        env.clock.advanceBy(250);
      });
      if (env.clock.activeIntervals().length > 0) {
        streamStarted = true;
        break;
      }
    }
    assert.equal(streamStarted, true, "demo should start streaming interval");
    assert.equal(env.clock.activeIntervals().length, 1);

    // Simulate background-tab throttling: fire pending timeouts (entering clear + loop restart)
    // WITHOUT advancing the active streaming interval so runLoop() restarts while the interval is still active.
    const staleInterval = env.clock.activeIntervals()[0]!;
    assert.ok(staleInterval, "expected an active streaming interval");
    act(() => {
      // Fire at most 2 timeouts: the 320ms entering-state clear and the loop-restart timeout.
      env.clock.fireNextTimeout();
      if (!staleInterval.cleared) {
        env.clock.fireNextTimeout();
      }
    });
    assert.equal(
      staleInterval.cleared,
      true,
      "loop restart must clear the still-running stream interval from the previous cycle",
    );
    assert.equal(
      env.clock.activeIntervals().length,
      0,
      "no leaked stream interval may remain right after loop restart",
    );

    // Advance into the next cycle's streaming phase and ensure still at most 1 active interval.
    let secondStreamStarted = false;
    for (let step = 0; step < 30; step += 1) {
      act(() => {
        env.clock.advanceBy(250);
      });
      if (env.clock.activeIntervals().length > 0) {
        secondStreamStarted = true;
        break;
      }
    }
    assert.equal(secondStreamStarted, true);
    assert.equal(
      env.clock.activeIntervals().length,
      1,
      "there must never be more than one active streaming interval",
    );

    // Unmount while streaming is active: every timeout and interval must be cleaned up.
    mounted.unmount();
    assert.equal(env.clock.activeIntervals().length, 0);
    assert.equal(env.clock.activeTimeouts().length, 0);
  } finally {
    env.cleanup();
  }
});

// Bugs #16 & #17: site-compact-mega.tsx:139 and :183
test("SiteCompactMega dispatches close event on open unmount, skips initial closed broadcast, and restores drilldown trigger focus under StrictMode", () => {
  const env = installDomEnv();
  try {
    const container = env.document.createElement("div");
    env.document.body.appendChild(container);

    const events: string[] = [];
    const onOpen = () => events.push("open");
    const onClose = () => events.push("close");
    env.window.addEventListener(DOCS_MOBILE_MEGA_OPEN_EVENT, onOpen);
    env.window.addEventListener(DOCS_MOBILE_MEGA_CLOSE_EVENT, onClose);

    const menus = [
      {
        key: "features",
        trigger: "Features",
        explore: "Explore Features",
        links: [{ label: "Overview", href: "/features" }],
      },
      {
        key: "resources",
        trigger: "Resources",
        explore: "Explore Resources",
        links: [{ label: "Docs", href: "/docs" }],
      },
    ];

    // Bug #16 part 1: mounting closed must NOT dispatch a spurious close event.
    const mounted = mountWithLocale(
      container,
      createElement(SiteCompactMega, {
        open: false,
        onClose: () => {},
        menus,
        exploreLabel: "Explore",
        backLabel: "Back",
        frameClass: "",
      }),
      { strict: true },
    );
    assert.deepEqual(events, [], "mounting closed must not broadcast a close event");

    // Open menu under StrictMode, drill down to Features, then go Back.
    mounted.rerender(
      createElement(SiteCompactMega, {
        open: true,
        onClose: () => {},
        menus,
        exploreLabel: "Explore",
        backLabel: "Back",
        frameClass: "",
      }),
    );
    act(() => {
      env.clock.flushAnimationFrames();
    });

    const reveal = container.querySelector("#site-compact-mega");
    assert.ok(reveal);
    assert.ok(
      reveal.classList.contains("overflow-clip"),
      "autofocus must not scroll the height wrapper",
    );
    assert.equal(
      env.document.activeElement,
      reveal.querySelector('[data-compact-mega-trigger="features"]'),
      "opening still focuses the first item",
    );

    // Click the second trigger ("resources") so it is NOT focusables[0] ("features") —
    // that way returning to root proves the drilldown trigger branch ran rather than falling back to focusables[0].
    const resourcesTrigger = container.querySelector<HTMLButtonElement>(
      '[data-compact-mega-trigger="resources"]',
    );
    assert.ok(resourcesTrigger, "resources trigger should exist");
    act(() => {
      resourcesTrigger.click();
    });
    act(() => {
      env.clock.flushAnimationFrames();
    });

    // Click the Back button in the nested resources panel.
    const backButtons = [...container.querySelectorAll("button")].filter(
      (btn) => btn.textContent?.includes("Back"),
    );
    const activeBackButton = backButtons.at(-1);
    assert.ok(activeBackButton, "Back button should exist in nested panel");
    act(() => {
      activeBackButton.click();
    });
    act(() => {
      env.clock.flushAnimationFrames();
    });

    // Bug #17: under StrictMode, returning from nested panel to root must focus the resources trigger.
    assert.equal(
      env.document.activeElement,
      resourcesTrigger,
      "returning to root panel under StrictMode must focus the triggering button, not focusables[0]",
    );

    // Bug #16 part 2: unmounting while open === true must dispatch DOCS_MOBILE_MEGA_CLOSE_EVENT.
    events.length = 0;
    mounted.unmount();
    assert.deepEqual(
      events,
      ["close"],
      "unmounting SiteCompactMega while open must dispatch close event",
    );

    env.window.removeEventListener(DOCS_MOBILE_MEGA_OPEN_EVENT, onOpen);
    env.window.removeEventListener(DOCS_MOBILE_MEGA_CLOSE_EVENT, onClose);
  } finally {
    env.cleanup();
  }
});

// Bug #27: workspace-files-panel.tsx:93
test("WorkspaceFilesPanel ignores stale out-of-order directory results across workspace switches and unmounts", async () => {
  const env = installDomEnv();
  try {
    const container = env.document.createElement("div");
    env.document.body.appendChild(container);

    const workspaceARequests: Array<Deferred<{ entries: Array<{ name: string; kind: "file" | "dir" }> }>> = [];
    const workspaceBRequests: Array<Deferred<{ entries: Array<{ name: string; kind: "file" | "dir" }> }>> = [];

    const loadA = () => {
      const deferred = createDeferred<{ entries: Array<{ name: string; kind: "file" | "dir" }> }>();
      workspaceARequests.push(deferred);
      return deferred.promise;
    };
    const loadB = () => {
      const deferred = createDeferred<{ entries: Array<{ name: string; kind: "file" | "dir" }> }>();
      workspaceBRequests.push(deferred);
      return deferred.promise;
    };

    const mounted = mountWithLocale(
      container,
      createElement(WorkspaceFilesPanel, {
        workspaceRoot: "/work/alpha",
        listExplorerChildren: loadA,
      }),
      { strict: true },
    );

    assert.ok(workspaceARequests.length >= 1, "initial workspace root load should start");

    // Rapidly switch to workspace B before workspace A resolves.
    mounted.rerender(
      createElement(WorkspaceFilesPanel, {
        workspaceRoot: "/work/beta",
        listExplorerChildren: loadB,
      }),
    );
    assert.ok(workspaceBRequests.length >= 1, "new workspace root load should start");

    // Workspace B resolves first.
    await act(async () => {
      workspaceBRequests.at(-1)!.resolve({
        entries: [{ name: "beta-file.ts", kind: "file" }],
      });
      await Promise.resolve();
    });
    assert.ok(container.textContent?.includes("beta-file.ts"));

    // Now stale workspace A resolves late: it MUST NOT overwrite workspace B's file tree.
    await act(async () => {
      for (const req of workspaceARequests) {
        req.resolve({ entries: [{ name: "stale-alpha.ts", kind: "file" }] });
      }
      await Promise.resolve();
    });

    assert.ok(
      container.textContent?.includes("beta-file.ts"),
      "current workspace entries must remain visible",
    );
    assert.ok(
      !container.textContent?.includes("stale-alpha.ts"),
      "stale workspace entries must not overwrite newer workspace",
    );

    // Unmount while a third workspace request is still pending: late resolution must be a safe no-op.
    const workspaceCDeferred = createDeferred<{
      entries: Array<{ name: string; kind: "file" | "dir" }>;
    }>();
    mounted.rerender(
      createElement(WorkspaceFilesPanel, {
        workspaceRoot: "/work/gamma",
        listExplorerChildren: () => workspaceCDeferred.promise,
      }),
    );
    mounted.unmount();
    await act(async () => {
      workspaceCDeferred.resolve({ entries: [{ name: "gamma-late.ts", kind: "file" }] });
      await Promise.resolve();
    });
  } finally {
    env.cleanup();
  }
});

// Bug #29: workspace-terminal-tab.tsx:74
test("WorkspaceTerminalTab isolates per-effect PTY IDs in StrictMode, catches ptyCreate rejections, and survives locale changes", async () => {
  const env = installDomEnv();
  hooksGlobal.__siteTestTerminals = [];

  try {
    const container = env.document.createElement("div");
    env.document.body.appendChild(container);

    const createCalls: Array<Deferred<{ ok: true; id: string } | { ok: false; error: string }>> =
      [];
    const killedIds: string[] = [];
    const subscribers = new Set<{
      onData: (payload: { id: string; data: string }) => void;
      onExit: (payload: { id: string; exitCode: number }) => void;
    }>();

    const mockBridge = {
      ptyCreate: () => {
        const deferred = createDeferred<{ ok: true; id: string } | { ok: false; error: string }>();
        createCalls.push(deferred);
        return deferred.promise;
      },
      ptyWrite: () => {},
      ptyResize: () => {},
      ptyKill: async (id: string) => {
        killedIds.push(id);
      },
      openSystemTerminal: async () => {},
      ptySubscribe: (cb: {
        onData: (payload: { id: string; data: string }) => void;
        onExit: (payload: { id: string; exitCode: number }) => void;
      }) => {
        subscribers.add(cb);
        return () => {
          subscribers.delete(cb);
        };
      },
      readClipboardText: () => "",
      writeClipboardText: () => {},
    };

    Object.defineProperty(env.window, "spiritDesktop", {
      value: mockBridge,
      configurable: true,
    });

    // Mount under StrictMode: triggers two ptyCreate calls (run 1 cleaned up, run 2 live).
    const mounted = mountWithLocale(
      container,
      createElement(WorkspaceTerminalTab, { workspaceRoot: "/work/terminal-repo" }),
      { strict: true, locale: "en-US" },
    );

    assert.equal(createCalls.length, 2, "StrictMode should create two PTY requests");
    const liveTerminal = hooksGlobal.__siteTestTerminals.at(-1)!;
    assert.ok(liveTerminal);

    // Resolve run 2 (live) FIRST, then resolve run 1 (stale) SECOND.
    await act(async () => {
      createCalls[1]!.resolve({ ok: true, id: "pty-live" });
      await Promise.resolve();
    });
    await act(async () => {
      createCalls[0]!.resolve({ ok: true, id: "pty-stale" });
      await Promise.resolve();
    });

    assert.deepEqual(
      killedIds,
      ["pty-stale"],
      "stale late-resolving PTY must be killed without killing the live PTY",
    );

    // Emit data for pty-live: live terminal MUST receive it (not dropped by stale teardown clearing a shared ref).
    for (const sub of subscribers) {
      sub.onData({ id: "pty-live", data: "live-output-chunk" });
    }
    assert.ok(
      liveTerminal.writes.includes("live-output-chunk"),
      "live PTY output must still reach the live terminal after stale ptyCreate resolves",
    );

    // Switching locale must NOT kill or recreate the active PTY session.
    mounted.rerender(
      createElement(WorkspaceTerminalTab, { workspaceRoot: "/work/terminal-repo" }),
      "ja",
    );
    assert.equal(createCalls.length, 2, "locale change must not recreate the PTY");
    assert.deepEqual(killedIds, ["pty-stale"], "locale change must not kill the live PTY");

    // Verify ptyCreate rejection is caught cleanly and displays the error overlay.
    mounted.rerender(
      createElement(WorkspaceTerminalTab, { workspaceRoot: "/work/failing-repo" }),
      "en-US",
    );
    const latestCreate = createCalls.at(-1)!;
    await act(async () => {
      latestCreate.reject(new Error("spawn failed"));
      await Promise.resolve();
    });
    assert.ok(
      container.textContent?.includes("spawn failed"),
      "ptyCreate rejection must be caught and surfaced in the error UI",
    );

    mounted.unmount();
  } finally {
    delete hooksGlobal.__siteTestTerminals;
    env.cleanup();
  }
});

test("BrowserElementPickerOverlay preserves last geometry during hover-out fade and resets when hidden", () => {
  const env = installDomEnv();
  try {
    const container = env.document.createElement("div");
    env.document.body.appendChild(container);

    const rectHeadline = {
      left: 24,
      top: 40,
      width: 280,
      height: 52,
      right: 304,
      bottom: 92,
      x: 24,
      y: 40,
      toJSON: () => ({}),
    } as DOMRect;
    const rectCta = {
      left: 60,
      top: 140,
      width: 140,
      height: 36,
      right: 200,
      bottom: 176,
      x: 60,
      y: 140,
      toJSON: () => ({}),
    } as DOMRect;
    const targetRects = { headline: rectHeadline, cta: rectCta };

    const mounted = mountWithLocale(
      container,
      createElement(BrowserElementPickerOverlay, {
        targetRects,
        hoverTarget: "headline",
        selectedTarget: null,
        visible: true,
      }),
      { strict: true },
    );

    const getOverlay = () => container.querySelector<HTMLDivElement>("[aria-hidden='true']");
    let overlay = getOverlay();
    assert.ok(overlay, "overlay should render while visible");
    assert.equal(overlay.style.left, "24px");
    assert.equal(overlay.style.top, "40px");
    assert.equal(overlay.style.width, "280px");
    assert.equal(overlay.style.height, "52px");
    assert.equal(overlay.style.opacity, "1");

    // Hover off while visible stays true: opacity fades to 0 while keeping last geometry in place.
    mounted.rerender(
      createElement(BrowserElementPickerOverlay, {
        targetRects,
        hoverTarget: null,
        selectedTarget: null,
        visible: true,
      }),
    );
    overlay = getOverlay();
    assert.ok(overlay);
    assert.equal(overlay.style.left, "24px");
    assert.equal(overlay.style.top, "40px");
    assert.equal(overlay.style.width, "280px");
    assert.equal(overlay.style.height, "52px");
    assert.equal(overlay.style.opacity, "0");

    // Hover a new target: geometry updates to the new rect and opacity returns to 1.
    mounted.rerender(
      createElement(BrowserElementPickerOverlay, {
        targetRects,
        hoverTarget: "cta",
        selectedTarget: null,
        visible: true,
      }),
    );
    overlay = getOverlay();
    assert.ok(overlay);
    assert.equal(overlay.style.left, "60px");
    assert.equal(overlay.style.top, "140px");
    assert.equal(overlay.style.width, "140px");
    assert.equal(overlay.style.height, "36px");
    assert.equal(overlay.style.opacity, "1");

    // Hiding the overlay clears retained geometry before returning null.
    mounted.rerender(
      createElement(BrowserElementPickerOverlay, {
        targetRects,
        hoverTarget: null,
        selectedTarget: null,
        visible: false,
      }),
    );
    assert.equal(getOverlay(), null);

    mounted.rerender(
      createElement(BrowserElementPickerOverlay, {
        targetRects,
        hoverTarget: null,
        selectedTarget: null,
        visible: true,
      }),
    );
    overlay = getOverlay();
    assert.ok(overlay);
    assert.equal(overlay.style.left, "");
    assert.equal(overlay.style.top, "");
    assert.equal(overlay.style.width, "");
    assert.equal(overlay.style.height, "");
    assert.equal(overlay.style.opacity, "0");

    mounted.unmount();
  } finally {
    env.cleanup();
  }
});
