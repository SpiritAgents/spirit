import { useCallback, useMemo } from "react";
import type { HostApi } from "@/host-api";
import type {
  AddMarketplaceSourceRequest,
  AddMcpServerRequest,
  CreateRuleRequest,
  CreateSkillRequest,
  DeleteExtensionRequest,
  DeleteHookEntryRequest,
  DeleteMcpServerRequest,
  DeleteRuleRequest,
  DeleteSkillRequest,
  DesktopExtensionOpenLinkRequest,
  DesktopExtensionTabChromePatch,
  DesktopExtensionPageEvent,
  DesktopExtensionPageRequest,
  DesktopExtensionSearchQueryRequest,
  DesktopExtensionSearchRunRequest,
  DesktopExtensionWebViewEvent,
  DesktopExtensionWebViewRequest,
  DesktopMarketplaceInstallResult,
  DesktopMarketplaceUpdateResult,
  DesktopMcpServerInspection,
  DesktopSnapshot,
  DesktopWorkspaceToolsSnapshot,
  DesktopWorkspaceToolTab,
  ImportExtensionRequest,
  InstallBuiltInExtensionRequest,
  InstallMarketplaceExtensionRequest,
  InvokeExtensionActionRequest,
  McpAppCallToolRequest,
  McpAppCallToolResponse,
  McpAppReadResourceRequest,
  McpAppReadResourceResponse,
  McpAppUpdateModelContextRequest,
  RemoveMarketplaceSourceRequest,
  ReplyExtensionHostRequest,
  RequestExtensionUiGrantRequest,
  SaveHookEntryRequest,
  SetExtensionEnabledRequest,
  UpdateExtensionRequest,
  UpdateExtensionSettingsRequest,
} from "@spiritagent/api/types";
import { describeError, requireApi, type BusyAction } from "./helpers";

export interface UseExtensionRuntimeOptions {
  api: HostApi | null;
  applySnapshot: (next: DesktopSnapshot) => void;
  setBusyAction: (action: BusyAction) => void;
  setRuntimeError: (message: string) => void;
}

export function useExtensionRuntime({
  api,
  applySnapshot,
  setBusyAction,
  setRuntimeError,
}: UseExtensionRuntimeOptions) {
  const runThrowingSnapshotMutation = useCallback(
    async (busy: BusyAction, operation: (host: HostApi) => Promise<DesktopSnapshot>) => {
      if (!api) {
        return;
      }
      setBusyAction(busy);
      try {
        const next = await operation(api);
        applySnapshot(next);
        setRuntimeError("");
      } catch (error) {
        const message = describeError(error);
        setRuntimeError(message);
        throw new Error(message, { cause: error });
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot, setBusyAction, setRuntimeError],
  );

  const createSkill = useCallback(
    (request: CreateSkillRequest) =>
      runThrowingSnapshotMutation("skills", (host) => host.createSkill(request)),
    [runThrowingSnapshotMutation],
  );

  const deleteSkill = useCallback(
    (request: DeleteSkillRequest) =>
      runThrowingSnapshotMutation("skills", (host) => host.deleteSkill(request)),
    [runThrowingSnapshotMutation],
  );

  const createRule = useCallback(
    (request: CreateRuleRequest) =>
      runThrowingSnapshotMutation("rules", (host) => host.createRule(request)),
    [runThrowingSnapshotMutation],
  );

  const deleteRule = useCallback(
    (request: DeleteRuleRequest) =>
      runThrowingSnapshotMutation("rules", (host) => host.deleteRule(request)),
    [runThrowingSnapshotMutation],
  );

  const addMcpServer = useCallback(
    (request: AddMcpServerRequest) =>
      runThrowingSnapshotMutation("mcps", (host) => host.addMcpServer(request)),
    [runThrowingSnapshotMutation],
  );

  const deleteMcpServer = useCallback(
    (request: DeleteMcpServerRequest) =>
      runThrowingSnapshotMutation("mcps", (host) => host.deleteMcpServer(request)),
    [runThrowingSnapshotMutation],
  );

  const saveHookEntry = useCallback(
    (request: SaveHookEntryRequest) =>
      runThrowingSnapshotMutation("hooks", (host) => host.saveHookEntry(request)),
    [runThrowingSnapshotMutation],
  );

  const deleteHookEntry = useCallback(
    (request: DeleteHookEntryRequest) =>
      runThrowingSnapshotMutation("hooks", (host) => host.deleteHookEntry(request)),
    [runThrowingSnapshotMutation],
  );

  const inspectMcpServer = useCallback(
    async (name: string): Promise<DesktopMcpServerInspection> =>
      requireApi(api).inspectMcpServer(name),
    [api],
  );

  const mcpAppReadResource = useCallback(
    async (request: McpAppReadResourceRequest): Promise<McpAppReadResourceResponse> =>
      requireApi(api).mcpAppReadResource(request),
    [api],
  );

  const mcpAppCallTool = useCallback(
    async (request: McpAppCallToolRequest): Promise<McpAppCallToolResponse> =>
      requireApi(api).mcpAppCallTool(request),
    [api],
  );

  const mcpAppUpdateModelContext = useCallback(
    async (request: McpAppUpdateModelContextRequest): Promise<{ ok: true }> =>
      requireApi(api).mcpAppUpdateModelContext(request),
    [api],
  );

  const importExtension = useCallback(
    (request: ImportExtensionRequest) =>
      runThrowingSnapshotMutation("extensionsImport", (host) => host.importExtension(request)),
    [runThrowingSnapshotMutation],
  );

  const installBuiltInExtension = useCallback(
    (request: InstallBuiltInExtensionRequest) =>
      runThrowingSnapshotMutation("extensions", (host) => host.installBuiltInExtension(request)),
    [runThrowingSnapshotMutation],
  );

  const addMarketplaceSource = useCallback(
    async (request: AddMarketplaceSourceRequest): Promise<{ sourceId: string }> => {
      const host = requireApi(api, "runtime not ready");
      setBusyAction("extensions");
      try {
        const result = await host.addMarketplaceSource(request);
        applySnapshot(result.snapshot);
        setRuntimeError("");
        return { sourceId: result.sourceId ?? "" };
      } catch (error) {
        const message = describeError(error);
        setRuntimeError(message);
        throw new Error(message, { cause: error });
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot, setBusyAction, setRuntimeError],
  );

  const removeMarketplaceSource = useCallback(
    async (request: RemoveMarketplaceSourceRequest) => {
      const host = requireApi(api, "runtime not ready");
      setBusyAction("extensions");
      try {
        const next = await host.removeMarketplaceSource(request);
        applySnapshot(next);
        setRuntimeError("");
      } catch (error) {
        const message = describeError(error);
        setRuntimeError(message);
        throw new Error(message, { cause: error });
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot, setBusyAction, setRuntimeError],
  );

  const installMarketplaceExtension = useCallback(
    async (
      request: InstallMarketplaceExtensionRequest,
    ): Promise<DesktopMarketplaceInstallResult> => {
      const host = requireApi(api, "runtime not ready");
      setBusyAction("extensions");
      try {
        const result = await host.installMarketplaceExtension(request);
        applySnapshot(result.snapshot);
        setRuntimeError("");
        return { status: "installed" };
      } catch (error) {
        const message = describeError(error);
        setRuntimeError(message);
        throw new Error(message, { cause: error });
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot, setBusyAction, setRuntimeError],
  );

  const updateExtension = useCallback(
    async (request: UpdateExtensionRequest): Promise<DesktopMarketplaceUpdateResult> => {
      const host = requireApi(api, "runtime not ready");
      setBusyAction("extensions");
      try {
        const result = await host.updateExtension(request);
        if (result.status === "updated") {
          applySnapshot(result.snapshot);
          setRuntimeError("");
          return { status: "updated" };
        }
        return { status: "up-to-date" };
      } catch (error) {
        const message = describeError(error);
        setRuntimeError(message);
        throw new Error(message, { cause: error });
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot, setBusyAction, setRuntimeError],
  );

  const deleteExtension = useCallback(
    (request: DeleteExtensionRequest) =>
      runThrowingSnapshotMutation("extensions", (host) => host.deleteExtension(request)),
    [runThrowingSnapshotMutation],
  );

  const setExtensionEnabled = useCallback(
    (request: SetExtensionEnabledRequest) =>
      runThrowingSnapshotMutation("extensions", (host) => host.setExtensionEnabled(request)),
    [runThrowingSnapshotMutation],
  );

  const invokeExtensionAction = useCallback(
    async (request: InvokeExtensionActionRequest) => {
      if (!api) {
        return;
      }
      setBusyAction("extensions");
      try {
        const result = await api.invokeExtensionAction(request);
        setRuntimeError("");
        return result;
      } catch (error) {
        const message = describeError(error);
        setRuntimeError(message);
        throw new Error(message, { cause: error });
      } finally {
        setBusyAction("");
      }
    },
    [api, setBusyAction, setRuntimeError],
  );

  const updateExtensionSettings = useCallback(
    (request: UpdateExtensionSettingsRequest) =>
      runThrowingSnapshotMutation("extensions", (host) => host.updateExtensionSettings(request)),
    [runThrowingSnapshotMutation],
  );

  const resolveExtensionUi = useCallback(
    async (requestId: string, result: unknown) => {
      if (!api) {
        return;
      }
      try {
        const next = await api.resolveExtensionUi({ requestId, result });
        applySnapshot(next);
      } catch (error) {
        setRuntimeError(describeError(error));
      }
    },
    [api, applySnapshot, setRuntimeError],
  );

  const requestExtensionUiGrant = useMemo(() => {
    const fn = api?.requestExtensionUiGrant;
    if (!fn) {
      return undefined;
    }
    return (request: RequestExtensionUiGrantRequest) => fn(request);
  }, [api]);

  const replyExtensionHostRequest = useCallback(
    async (request: ReplyExtensionHostRequest) => {
      if (!api?.replyExtensionHostRequest) {
        return;
      }
      try {
        const next = await api.replyExtensionHostRequest(request);
        applySnapshot(next);
      } catch (error) {
        setRuntimeError(describeError(error));
      }
    },
    [api, applySnapshot, setRuntimeError],
  );

  const getWorkspaceToolTabs = useCallback(
    async () => requireApi(api, "Desktop host is unavailable.").getWorkspaceToolTabs(),
    [api],
  );

  const syncWorkspaceToolTabs = useCallback(
    async (request: {
      expectedRevision: number;
      tabs: DesktopWorkspaceToolTab[];
      activeTabId: string;
    }) => requireApi(api, "Desktop host is unavailable.").syncWorkspaceToolTabs(request),
    [api],
  );

  const subscribeWorkspaceToolTabsUpdates = useCallback(
    (callback: (snapshot: DesktopWorkspaceToolsSnapshot) => void) =>
      api ? api.subscribeWorkspaceToolTabsUpdates(callback) : () => {},
    [api],
  );

  const invokeExtensionPageRequest = useCallback(
    async (request: DesktopExtensionPageRequest) =>
      requireApi(api, "Desktop host is unavailable.").invokeExtensionPageRequest(request),
    [api],
  );

  const openExtensionLink = useCallback(
    (request: DesktopExtensionOpenLinkRequest) =>
      api ? api.openExtensionLink(request) : Promise.resolve(false),
    [api],
  );

  const queryExtensionSearch = useCallback(
    async (request: DesktopExtensionSearchQueryRequest) =>
      requireApi(api, "Desktop host is unavailable.").queryExtensionSearch(request),
    [api],
  );

  const runExtensionSearchItem = useCallback(
    async (request: DesktopExtensionSearchRunRequest) => {
      try {
        await requireApi(api, "Desktop host is unavailable.").runExtensionSearchItem(request);
        setRuntimeError("");
      } catch (error) {
        setRuntimeError(describeError(error));
      }
    },
    [api, setRuntimeError],
  );

  const setExtensionTabChrome = useCallback(
    async (request: {
      extensionId: string;
      instanceId: string;
      patch: DesktopExtensionTabChromePatch;
    }) => requireApi(api, "Desktop host is unavailable.").setExtensionTabChrome(request),
    [api],
  );

  const subscribeExtensionPageEvents = useCallback(
    (callback: (event: DesktopExtensionPageEvent) => void) =>
      api ? api.subscribeExtensionPageEvents(callback) : () => {},
    [api],
  );

  const invokeExtensionWebView = useCallback(
    async (request: DesktopExtensionWebViewRequest) =>
      requireApi(api, "Desktop host is unavailable.").invokeExtensionWebView(request),
    [api],
  );

  const subscribeExtensionWebViewEvents = useCallback(
    (callback: (event: DesktopExtensionWebViewEvent) => void) =>
      api?.subscribeExtensionWebViewEvents?.(callback) ?? (() => {}),
    [api],
  );

  return {
    createSkill,
    deleteSkill,
    createRule,
    deleteRule,
    addMcpServer,
    deleteMcpServer,
    saveHookEntry,
    deleteHookEntry,
    inspectMcpServer,
    mcpAppReadResource,
    mcpAppCallTool,
    mcpAppUpdateModelContext,
    importExtension,
    installBuiltInExtension,
    addMarketplaceSource,
    removeMarketplaceSource,
    installMarketplaceExtension,
    updateExtension,
    deleteExtension,
    setExtensionEnabled,
    invokeExtensionAction,
    updateExtensionSettings,
    resolveExtensionUi,
    requestExtensionUiGrant,
    replyExtensionHostRequest,
    getWorkspaceToolTabs,
    syncWorkspaceToolTabs,
    subscribeWorkspaceToolTabsUpdates,
    invokeExtensionPageRequest,
    openExtensionLink,
    queryExtensionSearch,
    runExtensionSearchItem,
    setExtensionTabChrome,
    subscribeExtensionPageEvents,
    invokeExtensionWebView,
    subscribeExtensionWebViewEvents,
  };
}
