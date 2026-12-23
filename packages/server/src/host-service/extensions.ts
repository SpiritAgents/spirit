import path from "node:path";

import { mergeEnabledExtensionSystemPrompts } from "@spiritagent/agent-core";
import {
  addMarketplaceSource,
  ALL_MARKETPLACE_SOURCE_ID,
  collectManifestContributionPointFileIcons,
  extensionExposesModelContext,
  installBuiltInExtension,
  installMarketplaceExtensionByName,
  listAllMarketplaceSources,
  matchLinkHandlerOrigin,
  readMarketplaceCatalog,
  readMarketplaceCatalogForSource,
  removeMarketplaceSource,
  updateExtensionById,
  type HostExtensionSettingsValues,
} from "@spiritagent/extensions";

import {
  parseHostExtensionEvent,
  parseHostExtensionWebViewEvent,
} from "../daemon/rpc-validators.js";

import {
  serializeListedHostExtension,
  serializeMarketplaceCatalogItem,
  serializeMarketplaceSource,
} from "../host-serializers.js";
import {
  decodeExtensionPageContext,
  optionalLocale,
  optionalNonEmptyString,
  optionalString,
  optionalStringArray,
  requireBoolean,
  requireEnum,
  requireNonEmptyString,
  requireRawNonEmptyString,
  requireRecord,
} from "./params.js";
import type { HostHandlerContext, HostRpcHandlerMap } from "./types.js";

const EXTENSION_PAGE_KINDS = ["page", "view", "tab"] as const;
const EXTENSION_UI_ASSET_KINDS = [...EXTENSION_PAGE_KINDS, "icon"] as const;

const EXTENSION_SEARCH_SCOPES = ["all", "tab"] as const;
const EXTENSION_SEARCH_TIMEOUT_MS = 20_000;
const activeSearchQueries = new Map<string, AbortController>();

function decodeExtensionSearch(params: Record<string, unknown>, ctx: HostHandlerContext) {
  const extensionId = requireNonEmptyString(params, "extensionId");
  return {
    extensionId,
    contributionId: requireNonEmptyString(params, "contributionId"),
    path: optionalStringArray(params, "path") ?? [],
    workspaceRoot: optionalString(params, "workspaceRoot") ?? "",
    host: ctx
      .getExtensionHostBridge()
      .createHostProxy(
        extensionId,
        ctx.caller?.clientId,
        optionalNonEmptyString(params, "windowId"),
      ),
    logger: console,
  };
}

async function refreshHostExtensions(ctx: HostHandlerContext): Promise<void> {
  const runtime = ctx.getExtensionRuntime();
  if (ctx.sessions?.refreshExtensions) {
    await ctx.sessions.refreshExtensions();
    if (ctx.sessions.extensionRuntime !== runtime) {
      await runtime.manager.refreshContributionPoints();
      runtime.notifyStateChanged();
    }
    return;
  }
  await runtime.manager.refreshContributionPoints();
  runtime.notifyStateChanged();
}

async function refreshAfterInventoryChange(ctx: HostHandlerContext): Promise<void> {
  try {
    await refreshHostExtensions(ctx);
  } finally {
    // The caller refreshes its own snapshot. Other UI clients share this installation.
    ctx.getExtensionHostBridge().notifyExtensionsChanged(ctx.caller?.clientId);
  }
}

export const extensionHandlers: HostRpcHandlerMap = {
  "host.listExtensions": async (params, ctx) => {
    const locale = optionalLocale(params);
    const items = await ctx.getExtensionRuntime().manager.list(locale ? { locale } : undefined);
    return Promise.all(items.map((item) => serializeListedHostExtension(item)));
  },

  "host.importExtension": async (params, ctx) => {
    const archiveBase64 = requireNonEmptyString(
      params,
      "archiveBase64",
      "extension archive is empty",
    );
    const fileName = optionalNonEmptyString(params, "fileName");
    let item;
    try {
      item = await ctx.getExtensionRuntime().manager.importArchive({
        archiveBase64,
        ...(fileName ? { fileName } : {}),
      });
    } finally {
      await refreshAfterInventoryChange(ctx);
    }
    return serializeListedHostExtension(item);
  },

  "host.deleteExtension": async (params, ctx) => {
    const id = requireNonEmptyString(params, "id", "missing extension id");
    try {
      await ctx.getExtensionRuntime().manager.remove(id);
    } finally {
      await refreshAfterInventoryChange(ctx);
    }
    return { id };
  },

  "host.setExtensionEnabled": async (params, ctx) => {
    const id = requireNonEmptyString(params, "id", "missing extension id");
    const enabled = requireBoolean(params, "enabled");
    try {
      await ctx.getExtensionRuntime().manager.setEnabled(id, enabled);
    } finally {
      await refreshAfterInventoryChange(ctx);
    }
    return { id, enabled };
  },

  "host.listMarketplaceCatalog": async (params, ctx) => {
    const locale = optionalLocale(params);
    const sourceId = optionalNonEmptyString(params, "sourceId");
    const context = ctx.marketplaceHostContext(locale);
    if (sourceId && sourceId !== ALL_MARKETPLACE_SOURCE_ID) {
      const sources = await listAllMarketplaceSources(context);
      const source = sources.find((candidate) => candidate.id === sourceId);
      if (!source) {
        throw new Error(`No marketplace with id "${sourceId}" is configured.`);
      }
      const read = await readMarketplaceCatalogForSource(context, source);
      return {
        items: read.items.map((item) => serializeMarketplaceCatalogItem(item, locale)),
        ...(read.warning ? { warning: read.warning } : {}),
      };
    }
    const read = await readMarketplaceCatalog(context);
    return {
      items: read.items.map((item) => serializeMarketplaceCatalogItem(item, locale)),
      ...(read.warnings.length > 0 ? { warning: read.warnings.join("\n") } : {}),
    };
  },

  "host.refreshExtensions": async (_params, ctx) => {
    await refreshHostExtensions(ctx);
    return {};
  },

  "host.ensureBuiltInExtensions": async (_params, ctx) => {
    try {
      await ctx.getExtensionRuntime().ensureSeeded();
    } finally {
      await ctx.sessions?.refreshHostedMcpServers?.();
    }
    return { ok: true };
  },

  "host.installBuiltInExtension": async (params, ctx) => {
    const id = requireNonEmptyString(params, "id", "missing extension id");
    const item = await installBuiltInExtension({
      spiritDataDir: ctx.spiritDataDir,
      extensionId: id,
    });
    try {
      await ctx.getExtensionRuntime().manager.deactivate(item.id);
    } finally {
      await refreshAfterInventoryChange(ctx);
    }
    return serializeListedHostExtension(item);
  },

  "host.listMarketplaceSources": async (params, ctx) => {
    const context = ctx.marketplaceHostContext(optionalLocale(params));
    const sources = await listAllMarketplaceSources(context);
    return sources.map((record) => serializeMarketplaceSource(record));
  },

  "host.addMarketplaceSource": async (params, ctx) => {
    const locator = requireNonEmptyString(params, "locator");
    const ref = optionalNonEmptyString(params, "ref");
    const record = await addMarketplaceSource(
      { spiritDataDir: ctx.spiritDataDir },
      locator,
      ref ? { ref } : undefined,
    );
    return serializeMarketplaceSource(record);
  },

  "host.removeMarketplaceSource": async (params, ctx) => {
    const name = requireNonEmptyString(params, "name", "missing marketplace name");
    const removed = await removeMarketplaceSource({ spiritDataDir: ctx.spiritDataDir }, name);
    return serializeMarketplaceSource(removed);
  },

  "host.installMarketplaceExtension": async (params, ctx) => {
    const name = requireNonEmptyString(params, "name", "missing extension name");
    const marketplace = optionalNonEmptyString(params, "marketplace");
    const item = await installMarketplaceExtensionByName(
      ctx.marketplaceHostContext(optionalLocale(params)),
      name,
      marketplace ? { marketplace } : undefined,
    );
    try {
      await ctx.getExtensionRuntime().manager.deactivate(item.id);
    } finally {
      await refreshAfterInventoryChange(ctx);
    }
    return { status: "installed", extension: await serializeListedHostExtension(item) };
  },

  "host.updateExtension": async (params, ctx) => {
    const id = requireNonEmptyString(params, "id", "missing extension id");
    const updated = await updateExtensionById(
      ctx.marketplaceHostContext(optionalLocale(params)),
      id,
    );
    if (!updated) {
      return { status: "up-to-date", id };
    }
    try {
      await ctx.getExtensionRuntime().manager.deactivate(updated.id);
    } finally {
      await refreshAfterInventoryChange(ctx);
    }
    return { status: "updated", extension: await serializeListedHostExtension(updated) };
  },

  "host.invokeExtensionAction": async (params, ctx) => {
    const extensionId =
      optionalNonEmptyString(params, "extensionId") ?? requireNonEmptyString(params, "id");
    const actionId = requireNonEmptyString(params, "actionId");
    const windowId = optionalNonEmptyString(params, "windowId");
    const result = await ctx.getExtensionRuntime().manager.invokeAction({
      extensionId,
      actionId,
      ...(params["params"] !== undefined ? { params: params["params"] } : {}),
      host: ctx
        .getExtensionHostBridge()
        .createHostProxy(extensionId, ctx.caller?.clientId, windowId),
      logger: console,
    });
    await ctx.sessions?.refreshExtensions?.();
    return result;
  },

  "host.invokeExtensionPageRequest": (params, ctx) => {
    const kind = requireEnum(params, "kind", EXTENSION_PAGE_KINDS, "invalid extension page kind");
    const extensionId = requireNonEmptyString(params, "extensionId");
    const contributionId = requireNonEmptyString(params, "contributionId");
    const instanceId = requireNonEmptyString(params, "instanceId");
    const requestMethod = requireNonEmptyString(params, "method");
    const windowId = optionalNonEmptyString(params, "windowId");
    return ctx.getExtensionRuntime().manager.invokePageRequest({
      kind,
      extensionId,
      contributionId,
      instanceId,
      method: requestMethod,
      ...(params["params"] !== undefined ? { params: params["params"] } : {}),
      context: decodeExtensionPageContext(params["context"]),
      host: ctx
        .getExtensionHostBridge()
        .createHostProxy(extensionId, ctx.caller?.clientId, windowId),
      logger: console,
    });
  },

  "host.openExtensionLink": async (params, ctx) => {
    const urlString = requireNonEmptyString(params, "url");
    if (!URL.canParse(urlString)) {
      return false;
    }
    const url = new URL(urlString);
    const sourceTabId = optionalNonEmptyString(params, "sourceTabId");
    const windowId = optionalNonEmptyString(params, "windowId");
    const manager = ctx.getExtensionRuntime().manager;
    const extensions = (await manager.list()).filter((item) => item.enabled);
    const candidates: Array<{
      extension: (typeof extensions)[number];
      handler: NonNullable<
        NonNullable<(typeof extensions)[number]["manifest"]["contributes"]>["ui"]
      >["linkHandlers"] extends Array<infer T> | undefined
        ? T
        : never;
      specificity: "exact" | "wildcard";
    }> = [];
    for (const extension of extensions) {
      for (const handler of extension.manifest.contributes?.ui?.linkHandlers ?? []) {
        const specificity = matchLinkHandlerOrigin(handler.origins, url);
        if (specificity) {
          candidates.push({ extension, handler, specificity });
        }
      }
    }
    candidates.sort((left, right) => {
      if (left.specificity !== right.specificity) {
        return left.specificity === "exact" ? -1 : 1;
      }
      return left.extension.id.localeCompare(right.extension.id);
    });
    for (const { extension, handler } of candidates) {
      const tab = extension.manifest.contributes?.ui?.tabs?.find((item) => item.id === handler.tab);
      if (tab?.authorization) {
        const configured = await manager.getAuthorizationConfigurations(extension.id);
        if (!configured[tab.authorization]) {
          continue;
        }
      }
      const handled = await manager.openLink({
        extensionId: extension.id,
        actionId: handler.id,
        url: url.href,
        ...(sourceTabId ? { sourceTabId } : {}),
        host: ctx
          .getExtensionHostBridge()
          .createHostProxy(extension.id, ctx.caller?.clientId, windowId),
        logger: console,
      });
      if (handled) {
        return true;
      }
    }
    return false;
  },

  "host.queryExtensionSearch": async (params, ctx) => {
    const request = decodeExtensionSearch(params, ctx);
    const query = (optionalString(params, "query") ?? "").trim();
    const scope = requireEnum(params, "scope", EXTENSION_SEARCH_SCOPES, "invalid search scope");
    const cursor = optionalString(params, "cursor");
    const key = JSON.stringify([
      requireNonEmptyString(params, "pickerId"),
      request.extensionId,
      request.contributionId,
    ]);
    const controller = new AbortController();
    activeSearchQueries.get(key)?.abort();
    activeSearchQueries.set(key, controller);
    try {
      return await ctx.getExtensionRuntime().manager.querySearch({
        ...request,
        query,
        scope,
        ...(cursor ? { cursor } : {}),
        signal: AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(EXTENSION_SEARCH_TIMEOUT_MS),
        ]),
      });
    } catch (error) {
      if (controller.signal.aborted) return null;
      throw error;
    } finally {
      if (activeSearchQueries.get(key) === controller) activeSearchQueries.delete(key);
    }
  },

  "host.runExtensionSearchItem": async (params, ctx) => {
    await ctx.getExtensionRuntime().manager.runSearchItem({
      ...decodeExtensionSearch(params, ctx),
      id: requireRawNonEmptyString(params, "id"),
    });
    return { ok: true };
  },

  "host.updateExtensionSettings": async (params, ctx) => {
    const id = optionalNonEmptyString(params, "id") ?? requireNonEmptyString(params, "extensionId");
    const rawValues = requireRecord(params, "values", "missing values");
    const updated = await ctx.getExtensionRuntime().manager.setSettingsValues({
      id,
      values: rawValues as HostExtensionSettingsValues,
    });
    await ctx.sessions?.refreshExtensions?.();
    return updated;
  },

  "host.dispatchExtensionWebViewEvent": async (params, ctx) => {
    const rawEvent = requireRecord(params, "event", "missing event");
    const event = parseHostExtensionWebViewEvent(rawEvent);
    const windowId = optionalNonEmptyString(params, "windowId");
    await ctx.getExtensionRuntime().manager.dispatchWebViewEvent({
      event,
      host: ctx
        .getExtensionHostBridge()
        .createHostProxy(event.extensionId, ctx.caller?.clientId, windowId),
      logger: console,
    });
    return { ok: true };
  },

  "host.resolveExtensionUiAsset": async (params, ctx) => {
    const kind = requireEnum(
      params,
      "kind",
      EXTENSION_UI_ASSET_KINDS,
      'invalid kind (expected "page" | "view" | "tab" | "icon")',
    );
    const extensionId = requireNonEmptyString(params, "extensionId");
    const listed = await ctx.getExtensionRuntime().manager.list();
    const item = listed.find((entry) => entry.id === extensionId && entry.enabled);
    if (!item) {
      return null;
    }
    let relativePath: string | undefined;
    if (kind !== "icon") {
      const id = requireNonEmptyString(params, "id");
      const ui = item.manifest.contributes?.ui;
      const entries = kind === "page" ? ui?.pages : kind === "view" ? ui?.views : ui?.tabs;
      relativePath = entries?.find((entry) => entry.id === id)?.path;
    } else {
      const iconPath = requireNonEmptyString(params, "path");
      const icons = [
        ...(item.manifest.contributes?.ui?.pages ?? []).map((page) => page.icon),
        ...(item.manifest.contributes?.ui?.tabs ?? []).map((tab) => tab.icon),
        ...(item.manifest.contributes?.ui?.search ?? []).flatMap((search) => [
          search.icon,
          ...(search.items ?? []).map((entry) => entry.icon),
        ]),
        ...(item.manifest.contributes?.providers ?? []).map((provider) => provider.icon),
        ...collectManifestContributionPointFileIcons(item.manifest),
      ];
      if (icons.some((icon) => icon?.type === "file" && icon.path === iconPath)) {
        relativePath = iconPath;
      }
    }
    if (!relativePath) {
      return null;
    }
    const filePath = path.resolve(item.directoryPath, ...relativePath.split("/"));
    const extensionRoot = path.resolve(item.directoryPath);
    if (filePath !== extensionRoot && !filePath.startsWith(`${extensionRoot}${path.sep}`)) {
      return null;
    }
    return { filePath, extensionRoot };
  },

  "host.dispatchExtensionEvent": async (params, ctx) => {
    const rawEvent = requireRecord(params, "event", "missing event");
    const event = parseHostExtensionEvent(rawEvent);
    const targetExtensionIds = optionalStringArray(params, "targetExtensionIds");
    const windowId = optionalNonEmptyString(params, "windowId");
    await ctx.getExtensionRuntime().manager.dispatchEvent({
      event,
      host: ctx.getExtensionHostBridge().createUnboundHostProxy(ctx.caller?.clientId, windowId),
      logger: console,
      ...(targetExtensionIds ? { targetExtensionIds } : {}),
    });
    return { ok: true };
  },

  "host.collectExtensionSystemPrompts": async (_params, ctx) => {
    const manager = ctx.getExtensionRuntime().manager;
    const [installed, collected] = await Promise.all([
      manager.list(),
      manager.collectSystemPromptContributions({
        host: ctx.getExtensionHostBridge().createUnboundHostProxy(ctx.caller?.clientId),
        logger: console,
      }),
    ]);
    return mergeEnabledExtensionSystemPrompts(
      installed
        .filter((item) => extensionExposesModelContext(item))
        .map((item) => ({
          extensionId: item.id,
          extensionName: item.manifest.displayName,
          enabled: item.enabled,
        })),
      collected.map((entry) => ({
        extensionId: entry.extensionId,
        extensionName: entry.extensionName,
        content: entry.content,
      })),
    );
  },

  "host.getExtensionSettings": (params, ctx) => {
    const id = optionalNonEmptyString(params, "id") ?? requireNonEmptyString(params, "extensionId");
    return ctx.getExtensionRuntime().manager.getSettingsValues(id);
  },

  "host.getExtensionAuthorizations": (params, ctx) => {
    const id = optionalNonEmptyString(params, "id") ?? requireNonEmptyString(params, "extensionId");
    return ctx.getExtensionRuntime().manager.getAuthorizationConfigurations(id);
  },
};
