import type {
  SpiritDesktopActionHost,
  SpiritDesktopTabListing,
  SpiritDesktopWebViewChange,
  SpiritDesktopWebViewDebugger,
  SpiritDesktopWebViewListing,
  SpiritDesktopWebViewState,
} from "@spiritagent/extension-sdk";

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
  private readonly instanceToViewId = new Map<string, string>();
  private readonly viewIdToInstance = new Map<string, string>();
  private readonly viewWaiters = new Map<
    string,
    Set<(change: SpiritDesktopWebViewChange) => void>
  >();
  private readonly pendingWaiterCancels = new Set<(error: Error) => void>();
  private disposed = false;
  private readonly unsubscribe: () => void;

  constructor(private readonly host: SpiritDesktopActionHost) {
    this.unsubscribe = host.webViews.onChange((change) => {
      if (this.disposed) return;
      if (change.kind === "destroyed") {
        this.untrackView(change.view.viewId);
        this.release(change.view.viewId);
      } else {
        this.trackView(change.view.instanceId, change.view.viewId);
      }
      const waiters = this.viewWaiters.get(change.view.instanceId);
      if (waiters) {
        for (const waiter of Array.from(waiters)) {
          waiter(change);
        }
      }
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubscribe();
    const disposedError = new Error("Browser automation was disposed.");
    for (const cancel of Array.from(this.pendingWaiterCancels)) {
      cancel(disposedError);
    }
    this.pendingWaiterCancels.clear();
    for (const viewId of Array.from(this.controlled.keys())) this.release(viewId, true);
    this.instanceToViewId.clear();
    this.viewIdToInstance.clear();
    this.viewWaiters.clear();
  }

  private trackView(instanceId: string, viewId: string): void {
    const previousViewId = this.instanceToViewId.get(instanceId);
    if (previousViewId && previousViewId !== viewId) {
      this.viewIdToInstance.delete(previousViewId);
    }
    const previousInstanceId = this.viewIdToInstance.get(viewId);
    if (previousInstanceId && previousInstanceId !== instanceId) {
      if (this.instanceToViewId.get(previousInstanceId) === viewId) {
        this.instanceToViewId.delete(previousInstanceId);
      }
    }
    this.instanceToViewId.set(instanceId, viewId);
    this.viewIdToInstance.set(viewId, instanceId);
  }

  private untrackView(viewId: string): void {
    const instanceId = this.viewIdToInstance.get(viewId);
    if (instanceId !== undefined) {
      this.viewIdToInstance.delete(viewId);
      if (this.instanceToViewId.get(instanceId) === viewId) {
        this.instanceToViewId.delete(instanceId);
      }
    }
  }

  private addViewWaiter(
    instanceId: string,
    listener: (change: SpiritDesktopWebViewChange) => void,
  ): () => void {
    let waiters = this.viewWaiters.get(instanceId);
    if (!waiters) {
      waiters = new Set();
      this.viewWaiters.set(instanceId, waiters);
    }
    waiters.add(listener);
    return () => {
      waiters.delete(listener);
      if (waiters.size === 0) {
        this.viewWaiters.delete(instanceId);
      }
    };
  }

  private release(viewId: string, detach = false): void {
    this.untrackView(viewId);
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
    const [tabs, views] = await Promise.all([this.browserTabs(), this.viewsByInstance()]);
    const tab = tabs.find((candidate) => candidate.instanceId === tabId);
    if (!tab) {
      throw new Error(`Unknown browser tab "${tabId}". List tabs with tabs.list.`);
    }
    return tabInfoFrom(tab, views.get(tabId)?.state);
  }

  /**
   * Resolves a tab's view using the persistent `webViews.onChange` listener (0 extra subscribe RPCs)
   * and parallel `tabs.list` + `webViews.list`, falling back to waiting if the view has not mounted yet.
   */
  private async resolveViewForTab(tabId: string): Promise<SpiritDesktopWebViewListing> {
    if (this.disposed) {
      throw new Error("Browser automation was disposed.");
    }
    let attachedDuringLookup: SpiritDesktopWebViewListing | undefined;
    const destroyedDuringLookup = new Set<string>();
    let resolvePending: ((view: SpiritDesktopWebViewListing) => void) | undefined;

    const removeWaiter = this.addViewWaiter(tabId, (change) => {
      if (change.kind === "destroyed") {
        destroyedDuringLookup.add(change.view.viewId);
        if (attachedDuringLookup?.viewId === change.view.viewId) {
          attachedDuringLookup = undefined;
        }
        return;
      }
      attachedDuringLookup = change.view;
      resolvePending?.(change.view);
    });

    try {
      const [tabs, views] = await Promise.all([this.browserTabs(), this.viewsByInstance()]);
      if (this.disposed) {
        throw new Error("Browser automation was disposed.");
      }
      const tab = tabs.find((candidate) => candidate.instanceId === tabId);
      if (!tab) {
        throw new Error(`Unknown browser tab "${tabId}". List tabs with tabs.list.`);
      }
      const listedView = views.get(tabId);
      const immediateView =
        attachedDuringLookup ??
        (listedView && !destroyedDuringLookup.has(listedView.viewId) ? listedView : undefined);
      if (immediateView) {
        this.trackView(tabId, immediateView.viewId);
        return immediateView;
      }

      return await new Promise<SpiritDesktopWebViewListing>((resolve, reject) => {
        if (this.disposed) {
          reject(new Error("Browser automation was disposed."));
          return;
        }
        let settled = false;
        const cancelWaiter = (error: Error): void => {
          settle(() => reject(error));
        };
        const settle = (finish: () => void) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolvePending = undefined;
          this.pendingWaiterCancels.delete(cancelWaiter);
          finish();
        };
        this.pendingWaiterCancels.add(cancelWaiter);
        resolvePending = (view) => settle(() => resolve(view));
        // A tab closed while waiting reports as unknown rather than as a page that never loaded.
        const timer = setTimeout(() => {
          if (this.disposed) {
            settle(() => reject(new Error("Browser automation was disposed.")));
            return;
          }
          this.requireTab(tabId).then(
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
      });
    } finally {
      removeWaiter();
    }
  }

  async controller(tabId: string): Promise<PageController> {
    if (this.disposed) {
      throw new Error("Browser automation was disposed.");
    }
    const cachedViewId = this.instanceToViewId.get(tabId);
    if (cachedViewId) {
      const cachedEntry = this.controlled.get(cachedViewId);
      if (cachedEntry) {
        return (await cachedEntry).controller;
      }
    }

    const view = await this.resolveViewForTab(tabId);
    if (this.disposed) {
      throw new Error("Browser automation was disposed.");
    }
    let entry = this.controlled.get(view.viewId);
    if (!entry) {
      entry = this.attach(view.viewId);
      this.controlled.set(view.viewId, entry);
      entry.catch(() => {
        if (this.controlled.get(view.viewId) === entry) {
          this.controlled.delete(view.viewId);
          this.untrackView(view.viewId);
        }
      });
    }
    return (await entry).controller;
  }

  private async attach(viewId: string): Promise<ControlledView> {
    const webViews = this.host.webViews;
    const session = await webViews.attachDebugger(viewId);
    if (this.disposed) {
      await session.detach().catch(() => undefined);
      throw new Error("Browser automation was disposed.");
    }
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
    const viewId = this.instanceToViewId.get(tabId);
    if (viewId) {
      this.release(viewId);
    }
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
