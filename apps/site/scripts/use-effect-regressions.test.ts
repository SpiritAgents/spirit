import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import React, { StrictMode, act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { createServer, type Plugin, type ViteDevServer } from "vite";

import type { DesignModeDemoState } from "../src/lib/design-mode-demo-state";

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
  siteTestTerminals?: MockTerminalInstance[];
};

const hooksGlobal = globalThis as unknown as TestHooksGlobal;
hooksGlobal.IS_REACT_ACT_ENVIRONMENT = true;

function createTestVitePlugin(): Plugin {
  const virtualXtermId = "\0site-test:xterm";
  const virtualFitAddonId = "\0site-test:xterm-fit";
  const virtualCssId = "\0site-test:empty-css";
  const virtualNextLinkId = "\0site-test:next-link";
  const virtualNextDynamicId = "\0site-test:next-dynamic";
  const virtualMarkdownId = "\0site-test:markdown";
  const virtualComposerId = "\0site-test:composer";

  return {
    name: "site-use-effect-regression-mocks",
    enforce: "pre",
    resolveId(source, importer) {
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
      if (source === "next/dynamic" || source.endsWith("/next/dynamic.js")) {
        return virtualNextDynamicId;
      }
      if (
        source === "@spiritagent/ui/composer" &&
        !importer?.endsWith("/use-preview-composer-suggestions.ts") &&
        !importer?.endsWith("/landing-multi-model-review-demo.tsx")
      ) {
        return virtualComposerId;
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
      if (id === virtualNextDynamicId) {
        return `
          import { createElement, useEffect, useState } from "react";
          export default function mockNextDynamic(loader) {
            let Resolved = null;
            let pending = null;
            function load() {
              if (!pending) {
                pending = Promise.resolve(loader()).then((mod) => {
                  Resolved = typeof mod === "function" ? mod : (mod?.default ?? null);
                  return Resolved;
                });
              }
              return pending;
            }
            return function DynamicComponent(props) {
              const [Comp, setComp] = useState(() => Resolved);
              useEffect(() => {
                if (Resolved) {
                  setComp(() => Resolved);
                  return;
                }
                let active = true;
                load().then((loaded) => {
                  if (active && loaded) setComp(() => loaded);
                });
                return () => {
                  active = false;
                };
              }, []);
              return Comp ? createElement(Comp, props) : null;
            };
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
              if (!globalThis.siteTestTerminals) {
                globalThis.siteTestTerminals = [];
              }
              globalThis.siteTestTerminals.push(this);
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
  callback: () => void;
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
      callback,
      nextFireAt: this.now + Math.max(0, delayMs),
      cleared: false,
    });
    return id;
  };

  clearTimeout = (id?: number): void => {
    if (id === undefined) return;
    const entry = this.entries.get(id);
    if (entry) {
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
    return [...this.entries.values()];
  }

  flushAnimationFrames(): void {
    const pending = [...this.rafQueue.entries()];
    this.rafQueue.clear();
    for (const [, cb] of pending) {
      cb(this.now);
    }
  }

  fireNextTimeout(): boolean {
    let earliest: FakeTimerEntry | null = null;
    for (const entry of this.entries.values()) {
      if (!earliest || entry.nextFireAt < earliest.nextFireAt) {
        earliest = entry;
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
let LocaleProvider: React.ComponentType<
  React.PropsWithChildren<{
    locale: string;
    rawMessages: unknown;
    desktopFallbackMessages?: Readonly<Record<string, string>>;
  }>
>;
let getRawMessages: (locale: string) => unknown;
let getPrunedDesktopFallbackMessages: (locale: string) => Readonly<Record<string, string>>;
let TooltipProvider: React.ComponentType<{ children: ReactNode }>;
let DesktopConversationPreview: React.ComponentType<Record<string, unknown>>;
let DesktopModelsPreview: React.ComponentType<Record<string, unknown>>;
let LandingMultiModelReviewDemo: React.ComponentType;
let SiteCompactMega: React.ComponentType<Record<string, unknown>>;
let WorkspaceFilesPanel: React.ComponentType<Record<string, unknown>>;
let WorkspaceTerminalTab: React.ComponentType<Record<string, unknown>>;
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
    messagesMod,
    desktopPacksMod,
    tooltipMod,
    convMod,
    modelsMod,
    reviewDemoMod,
    compactMegaMod,
    layoutMod,
    filesPanelMod,
    terminalTabMod,
  ] = await Promise.all([
    viteServer.ssrLoadModule("/src/i18n/provider.tsx"),
    viteServer.ssrLoadModule("/src/i18n/messages.ts"),
    viteServer.ssrLoadModule("/src/i18n/desktop-packs.ts"),
    viteServer.ssrLoadModule("@spiritagent/ui/tooltip"),
    viteServer.ssrLoadModule("/src/components/desktop-conversation-preview.tsx"),
    viteServer.ssrLoadModule("/src/components/desktop-models-preview.tsx"),
    viteServer.ssrLoadModule("/src/components/landing-multi-model-review-demo.tsx"),
    viteServer.ssrLoadModule("/src/components/site-compact-mega.tsx"),
    viteServer.ssrLoadModule("/src/lib/site-layout.ts"),
    viteServer.ssrLoadModule("/src/components/workspace-files-panel.tsx"),
    viteServer.ssrLoadModule("/src/components/workspace-terminal-tab.tsx"),
  ]);

  LocaleProvider = i18nMod.LocaleProvider;
  getRawMessages = messagesMod.getRawMessages;
  getPrunedDesktopFallbackMessages = desktopPacksMod.getPrunedDesktopFallbackMessages;
  TooltipProvider = tooltipMod.TooltipProvider;
  DesktopConversationPreview = convMod.DesktopConversationPreview;
  DesktopModelsPreview = modelsMod.DesktopModelsPreview;
  LandingMultiModelReviewDemo = reviewDemoMod.LandingMultiModelReviewDemo;
  SiteCompactMega = compactMegaMod.SiteCompactMega;
  DOCS_MOBILE_MEGA_OPEN_EVENT = layoutMod.DOCS_MOBILE_MEGA_OPEN_EVENT;
  DOCS_MOBILE_MEGA_CLOSE_EVENT = layoutMod.DOCS_MOBILE_MEGA_CLOSE_EVENT;
  WorkspaceFilesPanel = filesPanelMod.WorkspaceFilesPanel;
  WorkspaceTerminalTab = terminalTabMod.WorkspaceTerminalTab;
});

test.after(async () => {
  await viteServer?.close();
});

function mountWithLocale(
  container: HTMLElement,
  element: ReactNode,
  options?: { strict?: boolean; locale?: string },
): { rerender: (next: ReactNode, nextLocale?: string) => void; unmount: () => void } {
  const root = createRoot(container);
  const wrap = (node: ReactNode, locale = options?.locale ?? "en-US") => {
    const localized = createElement(
      LocaleProvider,
      {
        locale,
        rawMessages: getRawMessages(locale),
        desktopFallbackMessages: getPrunedDesktopFallbackMessages(locale),
      },
      node,
    );
    return options?.strict ? createElement(StrictMode, null, localized) : localized;
  };
  act(() => {
    root.render(wrap(element));
  });
  return {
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

test("the desktop preview keeps the selected extension page localized across language changes", async () => {
  const { SpiritDesktopWindow } = await viteServer.ssrLoadModule(
    "/src/components/spirit-desktop-window.tsx",
  );
  const { messagesByLocale } = await viteServer.ssrLoadModule("/src/i18n/messages.ts");
  const env = installDomEnv({ reducedMotion: true });
  try {
    const container = env.document.createElement("div");
    env.document.body.appendChild(container);
    const preview = createElement(SpiritDesktopWindow, {
      demoPlaybackActive: false,
      initialWorkspaceToolsOpen: false,
    });
    const mounted = mountWithLocale(container, preview);
    const page = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === messagesByLocale["en-US"].desktop.threadSidebar.automationPage,
    );
    assert.ok(page);
    act(() => page.click());
    for (const locale of Object.keys(messagesByLocale)) {
      mounted.rerender(preview, locale);
      const active = container.querySelector('button[aria-current="page"]');
      assert.ok(active, locale);
      assert.equal(active.textContent, messagesByLocale[locale].desktop.threadSidebar.automationPage, locale);
    }
    mounted.unmount();
  } finally {
    env.cleanup();
  }
});

test("switching demos and unmounting cancel pending manual replies while reduced motion shows the design immediately", async () => {
  const env = installDomEnv({ reducedMotion: true });
  try {
    const container = env.document.createElement("div");
    env.document.body.appendChild(container);
    const events: (Partial<DesignModeDemoState> | "tools" | "reset")[] = [];
    const preview = (props: Record<string, unknown>) =>
      createElement(
        TooltipProvider,
        null,
        createElement(DesktopConversationPreview, {
          fileTree: {},
          sessions: [],
          activeSessionPath: null,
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
          onSelectWorkspace: () => {},
          onAddWorkspace: () => {},
          onModelSelect: () => {},
          onWorkspaceToolsOpen: () => events.push("tools"),
          onDesignModeStateChange: (patch: Partial<DesignModeDemoState>) => events.push(patch),
          onDesignModeReset: () => events.push("reset"),
          ...props,
        }),
      );

    const sendMessage = () => {
      const fill = container.querySelector<HTMLButtonElement>("[data-mock-composer-fill]");
      assert.ok(fill);
      act(() => fill.click());
      const send = container.querySelector<HTMLButtonElement>("[data-mock-composer-submit]");
      assert.ok(send && !send.disabled);
      const existing = new Set(env.clock.activeTimeouts());
      act(() => send.click());
      const pending = env.clock.activeTimeouts().filter((timer) => !existing.has(timer));
      assert.ok(pending.length);
      return pending;
    };

    const mounted = mountWithLocale(
      container,
      preview({
        demoStaticSnapshot: "defaultEnd",
        demoPlaybackActive: false,
      }),
    );
    const messages = () => container.querySelectorAll('[data-spirit-surface="message-row"]');
    assert.ok(messages().length > 0);
    const firstReply = sendMessage();
    mounted.rerender(preview({ demoVariant: "designMode", demoPlaybackActive: true }));
    assert.ok(firstReply.every((timer) => timer.cleared));
    assert.ok(messages().length > 0);
    assert.partialDeepStrictEqual(events.at(-1), { headlineVariant: "improved" });

    mounted.rerender(preview({ demoVariant: "designMode", demoPlaybackActive: false }));
    const pausedReply = sendMessage();
    events.length = 0;
    mounted.unmount();
    await Promise.resolve();
    assert.ok(pausedReply.every((timer) => timer.cleared));
    assert.deepEqual(events, []);
  } finally {
    env.cleanup();
  }
});

test("disabling model playback closes demo dialogs but preserves a user's connection dialog", () => {
  const env = installDomEnv();
  try {
    const dialogHost = env.document.createElement("div");
    const container = env.document.createElement("div");
    env.document.body.append(dialogHost, container);
    const preview = (demoPlaybackActive: boolean) =>
      createElement(DesktopModelsPreview, {
        dialogContainer: dialogHost,
        demoPlaybackActive,
      });
    const dialog = () =>
      dialogHost.querySelector('[data-slot="window-dialog-content"][data-state="open"]');
    const waitForDialog = () => {
      for (let step = 0; step < 10 && !dialog(); step += 1) {
        act(() => {
          env.clock.fireNextTimeout();
        });
      }
      assert.ok(dialog());
    };
    const mounted = mountWithLocale(container, preview(true), { strict: true });
    waitForDialog();

    // A pending animation frame must not keep the demo dialog open.
    mounted.rerender(preview(false));
    assert.equal(dialog(), null);

    mounted.rerender(preview(true));
    waitForDialog();
    const provider = dialog()?.querySelector<HTMLButtonElement>(
      '[data-slot="scroll-area-viewport"] button',
    );
    assert.ok(provider);
    act(() => provider.click());
    mounted.rerender(preview(false));
    assert.ok(dialog());

    mounted.unmount();
    assert.equal(env.clock.activeTimeouts().length, 0);
  } finally {
    env.cleanup();
  }
});

test("reduced motion stops the active review demo and reveals the resolution immediately", async () => {
  const { messagesByLocale } = await viteServer.ssrLoadModule("/src/i18n/messages.ts");
  const { resolution } = messagesByLocale["en-US"].landing.agent.reviewDemo;
  const env = installDomEnv({ reducedMotion: false });
  try {
    const container = env.document.createElement("div");
    env.document.body.appendChild(container);
    const mounted = mountWithLocale(container, createElement(LandingMultiModelReviewDemo), {
      strict: true,
    });
    const visibleText = () => {
      const visible = container.cloneNode(true) as HTMLElement;
      for (const hidden of visible.querySelectorAll('[aria-hidden="true"]')) hidden.remove();
      return visible.textContent;
    };

    act(() => env.triggerAllInView(true));
    assert.ok(env.clock.activeTimeouts().length > 0);
    assert.ok(!visibleText().includes(resolution));
    act(() => env.setReducedMotion(true));

    assert.equal(env.clock.activeTimeouts().length, 0);
    assert.ok(visibleText().includes(resolution));
    mounted.unmount();
  } finally {
    env.cleanup();
  }
});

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

    const menu = (open: boolean) =>
      createElement(SiteCompactMega, {
        open,
        onClose: () => {},
        menus,
        exploreLabel: "Explore",
        backLabel: "Back",
        frameClass: "",
      });
    const mounted = mountWithLocale(container, menu(false), { strict: true });
    assert.deepEqual(events, [], "mounting closed must not broadcast a close event");
    mounted.rerender(menu(true));
    act(() => {
      env.clock.flushAnimationFrames();
    });

    const firstTrigger = container.querySelector('[data-compact-mega-trigger="features"]');
    assert.ok(firstTrigger);
    assert.equal(env.document.activeElement, firstTrigger);

    // Using the second trigger distinguishes focus restoration from the first-item fallback.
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

    const backButtons = [...container.querySelectorAll("button")].filter((btn) =>
      btn.textContent?.includes("Back"),
    );
    const activeBackButton = backButtons.at(-1);
    assert.ok(activeBackButton, "Back button should exist in nested panel");
    act(() => {
      activeBackButton.click();
    });
    act(() => {
      env.clock.flushAnimationFrames();
    });

    assert.equal(
      env.document.activeElement,
      resourcesTrigger,
      "returning to root panel under StrictMode must focus the triggering button, not focusables[0]",
    );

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

test("WorkspaceFilesPanel ignores stale out-of-order directory results across workspace switches and unmounts", async () => {
  const env = installDomEnv();
  try {
    const container = env.document.createElement("div");
    env.document.body.appendChild(container);

    type Listing = { entries: Array<{ name: string; kind: "file" | "dir" }> };
    function workspaceLoader() {
      const requests: PromiseWithResolvers<Listing>[] = [];
      const load = () => {
        const request = Promise.withResolvers<Listing>();
        requests.push(request);
        return request.promise;
      };
      return { requests, load };
    }
    const alpha = workspaceLoader();
    const beta = workspaceLoader();

    const mounted = mountWithLocale(
      container,
      createElement(WorkspaceFilesPanel, {
        workspaceRoot: "/work/alpha",
        listExplorerChildren: alpha.load,
      }),
      { strict: true },
    );

    assert.ok(alpha.requests.length >= 1, "initial workspace root load should start");

    mounted.rerender(
      createElement(WorkspaceFilesPanel, {
        workspaceRoot: "/work/beta",
        listExplorerChildren: beta.load,
      }),
    );
    assert.ok(beta.requests.length >= 1, "new workspace root load should start");

    await act(async () => {
      beta.requests.at(-1)!.resolve({
        entries: [{ name: "beta-file.ts", kind: "file" }],
      });
      await Promise.resolve();
    });
    assert.ok(container.textContent?.includes("beta-file.ts"));

    await act(async () => {
      for (const req of alpha.requests) {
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

    const workspaceCDeferred = Promise.withResolvers<Listing>();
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

test("WorkspaceTerminalTab isolates per-effect PTY IDs in StrictMode, catches ptyCreate rejections, and survives locale changes", async () => {
  const env = installDomEnv();
  hooksGlobal.siteTestTerminals = [];

  try {
    const container = env.document.createElement("div");
    env.document.body.appendChild(container);

    type PtyResult = { ok: true; id: string } | { ok: false; error: string };
    const createCalls: PromiseWithResolvers<PtyResult>[] = [];
    const killedIds: string[] = [];
    const subscribers = new Set<{
      onData: (payload: { id: string; data: string }) => void;
      onExit: (payload: { id: string; exitCode: number }) => void;
    }>();

    const mockBridge = {
      ptyCreate: () => {
        const deferred = Promise.withResolvers<PtyResult>();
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

    const mounted = mountWithLocale(
      container,
      createElement(WorkspaceTerminalTab, { workspaceRoot: "/work/terminal-repo" }),
      { strict: true, locale: "en-US" },
    );

    assert.equal(createCalls.length, 2, "StrictMode should create two PTY requests");
    const liveTerminal = hooksGlobal.siteTestTerminals.at(-1)!;
    assert.ok(liveTerminal);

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

    for (const sub of subscribers) {
      sub.onData({ id: "pty-live", data: "live-output-chunk" });
    }
    assert.ok(
      liveTerminal.writes.includes("live-output-chunk"),
      "live PTY output must still reach the live terminal after stale ptyCreate resolves",
    );

    mounted.rerender(
      createElement(WorkspaceTerminalTab, { workspaceRoot: "/work/terminal-repo" }),
      "ja",
    );
    assert.equal(createCalls.length, 2, "locale change must not recreate the PTY");
    assert.deepEqual(killedIds, ["pty-stale"], "locale change must not kill the live PTY");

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
    delete hooksGlobal.siteTestTerminals;
    env.cleanup();
  }
});
