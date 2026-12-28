import { readFile } from "node:fs/promises";

import { writeJsonAtomic } from "@spiritagent/config/atomic-file";

import type {
  DesktopExtensionListItem,
  DesktopWorkspaceExtensionToolTab,
  DesktopWorkspaceToolTab,
  DesktopWorkspaceToolsSnapshot,
} from "@spiritagent/api/types";
import {
  createInitialWorkspaceToolsState,
  createExtensionWorkspaceToolTab,
  defaultActiveWorkspaceToolTabId,
} from "../lib/workspace-tool-tabs.js";

const STORE_SCHEMA_VERSION = 1;
/** Every browser tab is a window of its own, so only the ones changed last are kept on disk. */
const MAX_STORED_WINDOWS = 64;

type WindowRecord = {
  tabs: DesktopWorkspaceToolTab[];
  activeTabId: string;
  revision: number;
  rendererRevision: number;
  /** Set once the tabs differ from what a new window starts with. */
  stored: boolean;
};

type PersistedTab = DesktopWorkspaceToolTab | Omit<DesktopWorkspaceExtensionToolTab, "channelId">;
type PersistedWindowRecord = {
  tabs: PersistedTab[];
  activeTabId: string;
};
type PersistedStore = {
  schemaVersion: typeof STORE_SCHEMA_VERSION;
  windows: Record<string, PersistedWindowRecord>;
};

export interface WorkspaceToolTabsRestoreContexts {
  workspaceRoots: ReadonlySet<string>;
  sessionKeys: ReadonlySet<string>;
  extensions: readonly DesktopExtensionListItem[];
}

/** Desktop-owned workspace tabs. Renderer and extension calls share these records. */
export class WorkspaceToolTabsStore {
  private loaded = false;
  private restoreReady = false;
  private readonly windows = new Map<string, WindowRecord>();
  private readonly listeners = new Set<
    (windowId: string, snapshot: DesktopWorkspaceToolsSnapshot) => void
  >();
  private tail: Promise<unknown> = Promise.resolve();

  constructor(private readonly filePath: string) {}

  getSnapshot(windowId: string): Promise<DesktopWorkspaceToolsSnapshot> {
    return this.enqueue(async () => {
      await this.ensureLoaded();
      const record = this.ensureWindow(windowId);
      return this.snapshot(windowId, record);
    });
  }

  setSnapshot(input: {
    windowId: string;
    expectedRevision: number;
    tabs: DesktopWorkspaceToolTab[];
    activeTabId: string;
  }): Promise<DesktopWorkspaceToolsSnapshot> {
    return this.enqueue(async () => {
      await this.ensureLoaded();
      assertValidTabs(input.tabs);
      const previous = this.ensureWindow(input.windowId);
      if (
        previous.revision !== input.expectedRevision &&
        previous.rendererRevision !== previous.revision
      ) {
        // Queued renderer writes may continue only while every newer revision is their own.
        // A host-side open/update must win over an older full-renderer snapshot.
        const snapshot = this.snapshot(input.windowId, previous);
        this.emit(input.windowId, snapshot);
        return snapshot;
      }
      if (
        previous.activeTabId === input.activeTabId &&
        JSON.stringify(previous.tabs) === JSON.stringify(input.tabs)
      ) {
        return this.snapshot(input.windowId, previous);
      }
      const next: WindowRecord = {
        tabs: structuredClone(input.tabs),
        activeTabId: input.activeTabId,
        revision: previous.revision + 1,
        rendererRevision: previous.revision + 1,
        stored: true,
      };
      this.windows.set(input.windowId, next);
      await this.persistWindow(input.windowId);
      const snapshot = this.snapshot(input.windowId, next);
      this.emit(input.windowId, snapshot);
      return snapshot;
    });
  }

  openExtensionTab(input: {
    preferInstanceId?: string;
    windowId: string;
    extensionId: string;
    contributionId: string;
    scope: DesktopWorkspaceExtensionToolTab["scope"];
    initialParams?: unknown;
    icon?: DesktopWorkspaceExtensionToolTab["icon"];
    reuse: "new" | "context" | "vacant";
    /** Select the tab; false opens or updates it in the background. */
    activate?: boolean;
  }): Promise<DesktopWorkspaceExtensionToolTab> {
    const activate = input.activate !== false;
    return this.enqueue(async () => {
      await this.ensureLoaded();
      const record = this.ensureWindow(input.windowId);
      if (input.reuse === "context" || input.reuse === "vacant") {
        const candidates = record.tabs.filter(
          (tab): tab is DesktopWorkspaceExtensionToolTab =>
            tab.kind === "extension" &&
            tab.extensionId === input.extensionId &&
            tab.contributionId === input.contributionId &&
            sameExtensionTabScope(tab.scope, input.scope),
        );
        const existing =
          input.reuse === "vacant"
            ? (candidates.find((tab) => tab.instanceId === input.preferInstanceId) ??
              candidates.find((tab) => tab.initialParams === undefined && !tab.tabTitle?.trim()))
            : (candidates.find((tab) => tab.instanceId === input.preferInstanceId) ??
              candidates.find((tab) => tab.id === record.activeTabId) ??
              candidates[0]);
        if (existing) {
          const changed =
            (activate && record.activeTabId !== existing.id) || input.initialParams !== undefined;
          if (changed) {
            if (input.initialParams !== undefined) {
              existing.initialParams = structuredClone(input.initialParams);
              existing.navigationRevision = (existing.navigationRevision ?? 0) + 1;
            }
            if (activate) record.activeTabId = existing.id;
            record.revision += 1;
            await this.persistWindow(input.windowId);
          }
          if (changed || activate) {
            this.emitRecord(input.windowId, record, activate);
          }
          return structuredClone(existing);
        }
      }
      const tab = createExtensionWorkspaceToolTab({
        extensionId: input.extensionId,
        contributionId: input.contributionId,
        scope: input.scope,
        ...(input.initialParams === undefined ? {} : { initialParams: input.initialParams }),
        ...(input.icon ? { icon: input.icon } : {}),
      });
      record.tabs = [...record.tabs, tab];
      if (activate) record.activeTabId = tab.id;
      record.revision += 1;
      await this.persistWindow(input.windowId);
      this.emitRecord(input.windowId, record, activate);
      return structuredClone(tab);
    });
  }

  /** An extension's tabs in the given windows, with the window and selection of each. */
  listExtensionTabs(input: {
    extensionId: string;
    windowIds: Iterable<string>;
  }): Promise<Array<DesktopWorkspaceExtensionToolTab & { windowId: string; active: boolean }>> {
    return this.enqueue(async () => {
      await this.ensureLoaded();
      const listed: Array<
        DesktopWorkspaceExtensionToolTab & { windowId: string; active: boolean }
      > = [];
      for (const windowId of new Set(input.windowIds)) {
        const record = this.ensureWindow(windowId);
        for (const tab of this.snapshot(windowId, record).tabs) {
          if (tab.kind === "extension" && tab.extensionId === input.extensionId) {
            listed.push({ ...tab, windowId, active: record.activeTabId === tab.id });
          }
        }
      }
      return listed;
    });
  }

  focusExtensionTab(input: {
    windowId: string;
    extensionId: string;
    instanceId: string;
  }): Promise<DesktopWorkspaceToolsSnapshot> {
    return this.enqueue(async () => {
      await this.ensureLoaded();
      const record = this.ensureWindow(input.windowId);
      const tab = requireOwnedExtensionTab(record, input);
      if (record.activeTabId !== tab.id) {
        record.activeTabId = tab.id;
        record.revision += 1;
        await this.persistWindow(input.windowId);
      }
      // Focusing shows the tab even when it is already selected behind a closed panel.
      const snapshot = this.snapshot(input.windowId, record);
      this.emit(input.windowId, snapshot, true);
      return snapshot;
    });
  }

  closeExtensionTab(input: {
    windowId: string;
    extensionId: string;
    instanceId: string;
  }): Promise<DesktopWorkspaceToolsSnapshot> {
    return this.enqueue(async () => {
      await this.ensureLoaded();
      const record = this.ensureWindow(input.windowId);
      requireOwnedExtensionTab(record, input);
      record.tabs = record.tabs.filter((tab) => tab.id !== input.instanceId);
      record.revision += 1;
      if (!record.tabs.some((tab) => tab.id === record.activeTabId)) {
        record.activeTabId = defaultActiveWorkspaceToolTabId(record.tabs);
      }
      await this.persistWindow(input.windowId);
      const snapshot = this.snapshot(input.windowId, record);
      this.emit(input.windowId, snapshot);
      return snapshot;
    });
  }

  updateExtensionTab(input: {
    windowId: string;
    extensionId: string;
    instanceId: string;
    patch: {
      title?: string;
      icon?: DesktopWorkspaceExtensionToolTab["icon"];
      dirty?: boolean;
      params?: unknown;
    };
  }): Promise<DesktopWorkspaceExtensionToolTab> {
    return this.enqueue(async () => {
      await this.ensureLoaded();
      const record = this.ensureWindow(input.windowId);
      requireOwnedExtensionTab(record, input);
      let updated: DesktopWorkspaceExtensionToolTab | undefined;
      record.tabs = record.tabs.map((tab) => {
        if (tab.kind !== "extension" || tab.id !== input.instanceId) {
          return tab;
        }
        const nextTab: DesktopWorkspaceExtensionToolTab = {
          ...tab,
          ...(input.patch.title === undefined ? {} : { tabTitle: input.patch.title || undefined }),
          ...(input.patch.icon === undefined ? {} : { icon: input.patch.icon }),
          ...(input.patch.dirty === undefined ? {} : { tabDirty: input.patch.dirty || undefined }),
        };
        if (input.patch.params !== undefined) {
          if (input.patch.params === null) {
            delete nextTab.initialParams;
          } else {
            nextTab.initialParams = structuredClone(input.patch.params);
          }
        }
        updated = nextTab;
        return updated;
      });
      if (!updated) {
        throw new Error(`Extension tab not found: ${input.instanceId}`);
      }
      record.revision += 1;
      await this.persistWindow(input.windowId);
      this.emitRecord(input.windowId, record);
      return structuredClone(updated);
    });
  }

  isRestoreReady(): boolean {
    return this.restoreReady;
  }

  async markRestoreReady(contexts: WorkspaceToolTabsRestoreContexts): Promise<void> {
    await this.enqueue(async () => {
      await this.ensureLoaded();
      if (this.restoreReady) {
        return;
      }
      const contributions = enabledContributions(contexts.extensions);
      let changed = false;
      for (const record of this.windows.values()) {
        const tabs = record.tabs.filter((tab) => {
          if (tab.kind !== "extension") {
            return true;
          }
          if (!contributions.has(`${tab.extensionId}\0${tab.contributionId}`)) {
            changed = true;
            return false;
          }
          if (
            tab.scope.kind === "workspace" &&
            !contexts.workspaceRoots.has(tab.scope.workspaceRoot)
          ) {
            changed = true;
            return false;
          }
          if (tab.scope.kind === "session" && !contexts.sessionKeys.has(tab.scope.sessionKey)) {
            changed = true;
            return false;
          }
          return true;
        });
        if (tabs.length !== record.tabs.length) {
          record.tabs = tabs;
          record.revision += 1;
          if (!tabs.some((tab) => tab.id === record.activeTabId)) {
            record.activeTabId = defaultActiveWorkspaceToolTabId(tabs);
          }
        }
      }
      this.restoreReady = true;
      if (changed) {
        await this.persist();
      }
      for (const [windowId, record] of this.windows) {
        this.emitRecord(windowId, record);
      }
    });
  }

  async reconcileExtensions(extensions: readonly DesktopExtensionListItem[]): Promise<void> {
    await this.enqueue(async () => {
      await this.ensureLoaded();
      if (!this.restoreReady) {
        return;
      }
      const contributions = enabledContributions(extensions);
      const changedWindows: Array<[string, WindowRecord]> = [];
      for (const [windowId, record] of this.windows) {
        const tabs = record.tabs.filter(
          (tab) =>
            tab.kind !== "extension" ||
            contributions.has(`${tab.extensionId}\0${tab.contributionId}`),
        );
        if (tabs.length === record.tabs.length) {
          continue;
        }
        record.tabs = tabs;
        record.revision += 1;
        if (!tabs.some((tab) => tab.id === record.activeTabId)) {
          record.activeTabId = defaultActiveWorkspaceToolTabId(tabs);
        }
        changedWindows.push([windowId, record]);
      }
      if (changedWindows.length > 0) {
        await this.persist();
        for (const [windowId, record] of changedWindows) {
          this.emitRecord(windowId, record);
        }
      }
    });
  }

  subscribe(
    listener: (windowId: string, snapshot: DesktopWorkspaceToolsSnapshot) => void,
  ): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const result = this.tail.then(work);
    this.tail = result.catch(() => undefined);
    return result;
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) {
      return;
    }
    let raw: string;
    try {
      raw = await readFile(this.filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        this.loaded = true;
        return;
      }
      throw error;
    }
    const parsed = JSON.parse(raw) as Partial<PersistedStore>;
    if (
      parsed.schemaVersion !== STORE_SCHEMA_VERSION ||
      !parsed.windows ||
      typeof parsed.windows !== "object"
    ) {
      throw new Error("Invalid workspace tool tabs persistence format.");
    }
    for (const [windowId, record] of Object.entries(parsed.windows)) {
      if (!record || !Array.isArray(record.tabs) || typeof record.activeTabId !== "string") {
        throw new Error(`Invalid workspace tool tabs window record: ${windowId}`);
      }
      const restoredTabs = record.tabs
        .filter(
          (tab) =>
            tab.kind !== "built-in" ||
            SUPPORTED_BUILT_IN_TOOL_TAB_KINDS.has(
              (tab as { builtInKind?: string }).builtInKind ?? "",
            ),
        )
        .map(restoreTab);
      assertValidTabs(restoredTabs);
      const activeTabId = restoredTabs.some((tab) => tab.id === record.activeTabId)
        ? record.activeTabId
        : defaultActiveWorkspaceToolTabId(restoredTabs);
      this.windows.set(windowId, {
        tabs: restoredTabs,
        activeTabId,
        revision: 0,
        rendererRevision: 0,
        stored: true,
      });
    }
    this.loaded = true;
  }

  private ensureWindow(windowId: string): WindowRecord {
    const existing = this.windows.get(windowId);
    if (existing) {
      return existing;
    }
    const initial = createInitialWorkspaceToolsState();
    const record: WindowRecord = {
      tabs: initial.tabs,
      activeTabId: initial.activeTabId,
      revision: 0,
      rendererRevision: 0,
      stored: false,
    };
    this.windows.set(windowId, record);
    return record;
  }

  private snapshot(windowId: string, record: WindowRecord): DesktopWorkspaceToolsSnapshot {
    return {
      windowId,
      tabs: structuredClone(record.tabs),
      activeTabId: record.activeTabId,
      restoreReady: this.restoreReady,
      revision: record.revision,
    };
  }

  /** Stores a changed window as the one changed last. */
  private async persistWindow(windowId: string): Promise<void> {
    const record = this.windows.get(windowId);
    if (record) {
      record.stored = true;
      this.windows.delete(windowId);
      this.windows.set(windowId, record);
    }
    await this.persist();
  }

  private async persist(): Promise<void> {
    const windows: Record<string, PersistedWindowRecord> = {};
    const stored = [...this.windows].filter(([, record]) => record.stored);
    for (const [windowId, record] of stored.slice(-MAX_STORED_WINDOWS)) {
      windows[windowId] = {
        tabs: record.tabs.map(persistTab),
        activeTabId: record.activeTabId,
      };
    }
    const document: PersistedStore = { schemaVersion: STORE_SCHEMA_VERSION, windows };
    await writeJsonAtomic(this.filePath, document);
  }

  /** `reveal` marks a host-side selection, which the renderer shows by opening the panel. */
  private emit(windowId: string, snapshot: DesktopWorkspaceToolsSnapshot, reveal = false): void {
    if (this.listeners.size === 0) {
      return;
    }
    const update: DesktopWorkspaceToolsSnapshot = reveal ? { ...snapshot, reveal: true } : snapshot;
    for (const listener of this.listeners) {
      listener(windowId, structuredClone(update));
    }
  }

  /** Emits an unshared snapshot directly to listeners, avoiding a double clone on the common 1-listener case. */
  private emitRecord(windowId: string, record: WindowRecord, reveal = false): void {
    if (this.listeners.size === 0) {
      return;
    }
    const listeners = [...this.listeners];
    const snapshot = this.snapshot(windowId, record);
    if (reveal) {
      snapshot.reveal = true;
    }
    for (let index = 0; index < listeners.length; index += 1) {
      listeners[index]!(
        windowId,
        index === listeners.length - 1 ? snapshot : structuredClone(snapshot),
      );
    }
  }
}

function sameExtensionTabScope(
  left: DesktopWorkspaceExtensionToolTab["scope"],
  right: DesktopWorkspaceExtensionToolTab["scope"],
): boolean {
  if (left.kind !== right.kind) {
    return false;
  }
  if (left.kind === "workspace" && right.kind === "workspace") {
    return left.workspaceRoot === right.workspaceRoot;
  }
  if (left.kind === "session" && right.kind === "session") {
    return left.sessionKey === right.sessionKey;
  }
  return true;
}

function enabledContributions(extensions: readonly DesktopExtensionListItem[]): Set<string> {
  const result = new Set<string>();
  for (const extension of extensions) {
    if (!extension.enabled) {
      continue;
    }
    for (const tab of extension.desktopTabs ?? []) {
      result.add(`${extension.id}\0${tab.id}`);
    }
  }
  return result;
}

function requireOwnedExtensionTab(
  record: WindowRecord,
  input: { extensionId: string; instanceId: string },
): DesktopWorkspaceExtensionToolTab {
  const tab = record.tabs.find(
    (candidate): candidate is DesktopWorkspaceExtensionToolTab =>
      candidate.kind === "extension" && candidate.instanceId === input.instanceId,
  );
  if (!tab || tab.extensionId !== input.extensionId) {
    throw new Error(`Extension tab not found or not owned by the caller: ${input.instanceId}`);
  }
  return tab;
}

function persistTab(tab: DesktopWorkspaceToolTab): PersistedTab {
  if (tab.kind === "extension") {
    return {
      id: tab.id,
      kind: "extension",
      extensionId: tab.extensionId,
      contributionId: tab.contributionId,
      instanceId: tab.instanceId,
      scope: structuredClone(tab.scope),
      ...(tab.navigationRevision === undefined
        ? {}
        : { navigationRevision: tab.navigationRevision }),
      ...(tab.initialParams === undefined
        ? {}
        : { initialParams: structuredClone(tab.initialParams) }),
    };
  }
  return {
    id: tab.id,
    kind: "built-in",
    builtInKind: tab.builtInKind,
    ...(tab.filesWorkspacePath === undefined ? {} : { filesWorkspacePath: tab.filesWorkspacePath }),
    ...(tab.filesViewMode === undefined ? {} : { filesViewMode: tab.filesViewMode }),
  };
}

function restoreTab(tab: PersistedTab): DesktopWorkspaceToolTab {
  if (tab.kind !== "extension") {
    return persistTab(tab) as DesktopWorkspaceToolTab;
  }
  return createExtensionWorkspaceToolTab({
    extensionId: tab.extensionId,
    contributionId: tab.contributionId,
    instanceId: tab.instanceId,
    scope: tab.scope,
    ...(tab.navigationRevision === undefined ? {} : { navigationRevision: tab.navigationRevision }),
    ...(tab.initialParams === undefined ? {} : { initialParams: tab.initialParams }),
  });
}

const SUPPORTED_BUILT_IN_TOOL_TAB_KINDS: ReadonlySet<string> = new Set([
  "files",
  "terminal",
  "git",
]);

function assertValidTabs(tabs: readonly DesktopWorkspaceToolTab[]): void {
  const ids = new Set<string>();
  for (const tab of tabs) {
    if (!tab || typeof tab.id !== "string" || !tab.id || ids.has(tab.id)) {
      throw new Error("Workspace tool tabs require unique non-empty ids.");
    }
    ids.add(tab.id);
    if (tab.kind === "built-in") {
      if (!SUPPORTED_BUILT_IN_TOOL_TAB_KINDS.has(tab.builtInKind)) {
        throw new Error(`Invalid built-in workspace tool tab: ${tab.id}`);
      }
      continue;
    }
    if (tab.kind !== "extension") {
      throw new Error("Invalid workspace tool tab kind.");
    }
    assertValidExtensionTab(tab);
  }
}

function assertValidExtensionTab(tab: DesktopWorkspaceExtensionToolTab): void {
  if (
    !tab.extensionId ||
    !tab.contributionId ||
    !tab.instanceId ||
    !tab.channelId ||
    tab.id !== tab.instanceId
  ) {
    throw new Error(`Invalid extension workspace tool tab identity: ${tab.id}`);
  }
  if (tab.scope.kind === "workspace" && !tab.scope.workspaceRoot) {
    throw new Error(`Extension tab ${tab.id} requires a workspace identity.`);
  }
  if (tab.scope.kind === "session" && !tab.scope.sessionKey) {
    throw new Error(`Extension tab ${tab.id} requires a session identity.`);
  }
  if (!["window-shared", "workspace", "session"].includes(tab.scope.kind)) {
    throw new Error(`Invalid extension tab scope: ${tab.id}`);
  }
}
