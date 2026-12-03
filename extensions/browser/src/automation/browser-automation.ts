import type {
  SpiritDesktopActionHost,
  SpiritDesktopTabListing,
  SpiritDesktopWebViewDebugger,
  SpiritDesktopWebViewListing,
  SpiritDesktopWebViewState,
} from "@spiritagent/extension-toolkit/desktop-ui";

import { normalizeBrowserUrl } from "../browser-url.js";
import { PageController } from "./page-controller.js";

export const BROWSER_TAB_CONTRIBUTION_ID = "browser";
const VIEW_ATTACH_TIMEOUT_MS = 15_000;

export interface BrowserTabInfo {
  id: string;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  error?: string;
  /** Selected tab of its Desktop window. */
  active: boolean;
}

interface ControlledView {
  viewId: string;
  debugger: SpiritDesktopWebViewDebugger;
  controller: PageController;
}

function tabUrlFromParams(params: unknown): string {
  const url = (params as { url?: unknown } | undefined)?.url;
  return typeof url === "string" ? url : "about:blank";
}

export function tabInfoFrom(
  tab: SpiritDesktopTabListing,
  state: SpiritDesktopWebViewState | undefined,
): BrowserTabInfo {
  return {
    id: tab.instanceId,
    url: state?.url || tabUrlFromParams(tab.initialParams),
    title: state?.title || tab.tabTitle || "",
    loading: state?.isLoading ?? false,
    canGoBack: state?.canGoBack ?? false,
    canGoForward: state?.canGoForward ?? false,
    ...(state?.error ? { error: state.error } : {}),
    active: tab.active,
  };
}

/** Origin shown in the access approval: the page's origin, or the URL itself without one. */
export function accessSubjectForUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.origin !== "null" ? parsed.origin : url;
  } catch {
    return url;
  }
}

/**
 * Agent-side model of the Desktop browser: tab ids are the browser tabs' instance ids, and each
 * tab Spirit uses gets one CDP-backed page controller while its web view lives.
 */
export class BrowserAutomation {
  private readonly controlled = new Map<string, Promise<ControlledView>>();
  private readonly unsubscribe: () => void;

  constructor(private readonly host: SpiritDesktopActionHost) {
    this.unsubscribe = host.webViews.onChange((change) => {
      if (change.kind === "destroyed") this.release(change.view.viewId);
    });
  }

  dispose(): void {
    this.unsubscribe();
    for (const viewId of this.controlled.keys()) this.release(viewId, true);
  }

  private release(viewId: string, detach = false): void {
    const entry = this.controlled.get(viewId);
    if (!entry) return;
    this.controlled.delete(viewId);
    void entry
      .then((view) => {
        view.controller.dispose();
        if (detach) return view.debugger.detach();
        return undefined;
      })
      .catch(() => undefined);
  }

  private async browserTabs(): Promise<SpiritDesktopTabListing[]> {
    return (await this.host.tabs.list()).filter(
      (tab) => tab.contributionId === BROWSER_TAB_CONTRIBUTION_ID,
    );
  }

  private async viewsByInstance(): Promise<Map<string, SpiritDesktopWebViewListing>> {
    const views = await this.host.webViews.list();
    return new Map(views.map((view) => [view.instanceId, view]));
  }

  async listTabs(): Promise<BrowserTabInfo[]> {
    const [tabs, views] = await Promise.all([this.browserTabs(), this.viewsByInstance()]);
    return tabs.map((tab) => tabInfoFrom(tab, views.get(tab.instanceId)?.state));
  }

  private async requireTab(tabId: string): Promise<SpiritDesktopTabListing> {
    const tab = (await this.browserTabs()).find((candidate) => candidate.instanceId === tabId);
    if (!tab) {
      throw new Error(`Unknown browser tab "${tabId}". List tabs with tabs.list.`);
    }
    return tab;
  }

  async tabInfo(tabId: string): Promise<BrowserTabInfo> {
    const tab = await this.requireTab(tabId);
    const view = (await this.viewsByInstance()).get(tabId);
    return tabInfoFrom(tab, view?.state);
  }

  /** Subscribes before listing, so a view that attaches while the list is in flight is seen. */
  private waitForView(instanceId: string): Promise<SpiritDesktopWebViewListing> {
    return new Promise<SpiritDesktopWebViewListing>((resolve, reject) => {
      let settled = false;
      const settle = (finish: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        unsubscribe();
        finish();
      };
      const unsubscribe = this.host.webViews.onChange((change) => {
        if (change.kind !== "destroyed" && change.view.instanceId === instanceId) {
          settle(() => resolve(change.view));
        }
      });
      // A tab closed while waiting reports as unknown rather than as a page that never loaded.
      const timer = setTimeout(() => {
        this.requireTab(instanceId).then(
          () =>
            settle(() =>
              reject(
                new Error(
                  "The tab's page did not load in a Desktop window. Show it with tabs.focus, then retry.",
                ),
              ),
            ),
          (error: unknown) => settle(() => reject(error)),
        );
      }, VIEW_ATTACH_TIMEOUT_MS);
      this.viewsByInstance().then(
        (views) => {
          const existing = views.get(instanceId);
          if (existing) settle(() => resolve(existing));
        },
        (error: unknown) => settle(() => reject(error)),
      );
    });
  }

  async controller(tabId: string): Promise<PageController> {
    await this.requireTab(tabId);
    const view = await this.waitForView(tabId);
    let entry = this.controlled.get(view.viewId);
    if (!entry) {
      entry = this.attach(view.viewId);
      this.controlled.set(view.viewId, entry);
      entry.catch(() => {
        if (this.controlled.get(view.viewId) === entry) this.controlled.delete(view.viewId);
      });
    }
    return (await entry).controller;
  }

  private async attach(viewId: string): Promise<ControlledView> {
    const webViews = this.host.webViews;
    const session = await webViews.attachDebugger(viewId);
    const controller = new PageController({
      cdp: session,
      navigate: (url) => webViews.navigate(viewId, url),
      goBack: () => webViews.goBack(viewId),
      goForward: () => webViews.goForward(viewId),
      reload: () => webViews.reload(viewId),
      getState: () => webViews.getState(viewId),
      capture: (rect) => webViews.capture(viewId, rect),
      downloads: () => session.downloads(),
    });
    session.onDetach(() => this.release(viewId));
    try {
      await controller.initialize();
    } catch (error) {
      controller.dispose();
      await session.detach().catch(() => undefined);
      throw error;
    }
    return { viewId, debugger: session, controller };
  }

  async openTab(rawUrl: string, focus: boolean): Promise<BrowserTabInfo> {
    const url = browserAddress(rawUrl);
    const tab = await this.host.tabs.open({
      contributionId: BROWSER_TAB_CONTRIBUTION_ID,
      reuse: "new",
      activate: focus,
      initialParams: { url },
    });
    const controller = await this.controller(tab.instanceId);
    await controller.waitForLoad();
    return this.tabInfo(tab.instanceId);
  }

  async focusTab(tabId: string): Promise<BrowserTabInfo> {
    await this.requireTab(tabId);
    await this.host.tabs.focus(tabId);
    return this.tabInfo(tabId);
  }

  async closeTab(tabId: string): Promise<void> {
    await this.requireTab(tabId);
    await this.host.tabs.close(tabId);
  }

  /** The approval subject of a tab: its current page origin. */
  async tabAccessSubject(tabId: string): Promise<string> {
    return accessSubjectForUrl((await this.tabInfo(tabId)).url);
  }
}

/**
 * The address a tool loads for a requested URL: normalized as the address bar does, http(s)
 * only, and without embedded credentials. Checks run on this result, which is what loads.
 */
export function browserAddress(rawUrl: string): string {
  const url = normalizeBrowserUrl(rawUrl);
  if (!url) throw new Error(`Cannot open "${rawUrl}": only http and https addresses load.`);
  const parsed = new URL(url);
  if (parsed.username || parsed.password) {
    throw new Error("Addresses with embedded credentials are refused.");
  }
  return url;
}

export function accessSubjectForOpen(rawUrl: unknown): string {
  if (typeof rawUrl !== "string") throw new Error("url must be a string.");
  return accessSubjectForUrl(browserAddress(rawUrl));
}
