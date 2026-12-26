import type { SpiritDesktopActionHost, SpiritSearchResult } from "@spiritagent/extension-sdk";
import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import {
  compareMarketplaceVersions,
  parseMarketplaceVersion,
  satisfiesSemverRange,
} from "@spiritagent/extension-toolkit";
import { product } from "@spiritagent/product";

import {
  createScopedContributionPointsRegistry,
  type HostExtensionContributionPointStore,
} from "./contribution-points.js";
import {
  listInstalledExtensions,
  requireEnabledExtension,
  requireInstalledExtension,
} from "./install.js";
import { resolveExtensionContextLocale } from "./localization.js";
import {
  matchLinkHandlerOrigin,
  type ActivatedExtensionProvider,
  type ActivateExtensionProviderRequest,
  type CollectExtensionSystemPromptContributionsRequest,
  type CreateExtensionMcpServerRequest,
  type DispatchExtensionEventRequest,
  type DispatchExtensionWebViewEventRequest,
  type HostActivatedExtension,
  type HostExtensionActivationContext,
  type HostExtensionActivationEventName,
  type HostExtensionApiConsumer,
  type HostExtensionApisAccessor,
  type HostExtensionConsumeDeclaration,
  type HostExtensionContributionPointsRegistry,
  type HostExtensionEvent,
  type HostExtensionManifest,
  type HostExtensionMcpServer,
  type HostExtensionProductInfo,
  type HostExtensionRuntimeInfo,
  type HostExtensionSearchContext,
  type HostExtensionSearchProvider,
  type HostExtensionSecretsAccessor,
  type HostExtensionSettingsAccessor,
  type HostExtensionSystemPromptContribution,
  type HostInstalledExtension,
  type InvokeExtensionActionRequest,
  type InvokeExtensionPageRequest,
  type QueryExtensionSearchRequest,
  type RunExtensionRequest,
  type RunExtensionSearchItemRequest,
} from "./manifest/types.js";
import { parseExtensionSearchResult } from "./search-result.js";
import { createSecretsAccessor, createSettingsAccessor } from "./settings-secrets.js";
import type { ExtensionManagementContext, ExtensionStateStore } from "./storage.js";

const EXTENSION_PRODUCT_INFO: HostExtensionProductInfo = Object.freeze({
  name: product.name,
});

function resolveRuntimeLocale(localeSource: ExtensionManagementContext["locale"]): string {
  return resolveExtensionContextLocale(localeSource)?.trim() || "en-US";
}

const activationStackStorage = new AsyncLocalStorage<readonly string[]>();

// Timers and promises created by activate() retain their async context. Once
// that specific activation has settled they no longer form a dependency chain.
function liveActivationStack(activatedExtensions: Map<string, ActivatedExtensionCacheEntry>) {
  const stack = activationStackStorage.getStore();
  const owner = stack?.at(-1);
  return owner && activatedExtensions.get(owner)?.currentActivationStack === stack
    ? stack
    : undefined;
}

class CircularExtensionDependencyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CircularExtensionDependencyError";
  }
}

export interface ResolvedConsumedExtensionApi {
  providerId: string;
  providerEntry: ActivatedExtensionCacheEntry;
  optional: boolean;
  scope?: AbortController;
  version: string;
  api: unknown;
}

// Export values are otherwise opaque, including ordinary functions. Only an object
// returned by apis.scoped() can request a host-bound consumer identity.
const scopedApiFactories = new WeakMap<object, (consumer: HostExtensionApiConsumer) => unknown>();

export interface ActivatedExtensionCacheEntry {
  lifecycle: AbortController;
  activation?: Promise<void>;
  activationSettled: boolean;
  deactivating: boolean;
  deactivation?: Promise<void> | undefined;
  /** Provider IDs this entry is currently awaiting during activation (for concurrent cycle detection). */
  activatingDependencies: Set<string>;
  /** Reference counts per activating dependency so parallel consumes targeting one provider stay tracked. */
  activatingDependencyCounts?: Map<string, number>;
  /** Active stack while this extension's activation is running; cleared once settled. */
  currentActivationStack?: readonly string[] | undefined;
  id: string;
  installedAtUnixMs: number;
  activationEvents: readonly HostExtensionActivationEventName[];
  runtimeInfo: HostExtensionRuntimeInfo;
  consumedApis: Map<string, ResolvedConsumedExtensionApi>;
  apiWatchers: Map<string, Set<(api: unknown) => void>>;
  pendingApiRefresh?: { signal: AbortSignal | undefined };
  dependents: Set<string>;
  apiBindings: {
    accessor: HostExtensionApisAccessor;
    resolve(apiId: string, signal?: AbortSignal): Promise<unknown>;
  };
  activatedExtension?: HostActivatedExtension;
  onEvent?: HostActivatedExtension["onEvent"];
  dispose?: HostActivatedExtension["dispose"];
}

export async function runInstalledExtension<THostApi>(
  context: ExtensionManagementContext,
  activatedExtensions: Map<string, ActivatedExtensionCacheEntry>,
  stateStore: ExtensionStateStore,
  contributionPoints: HostExtensionContributionPointStore,
  request: RunExtensionRequest<THostApi>,
): Promise<void> {
  request.signal?.throwIfAborted();
  const target = await requireEnabledExtension(context, request.id);
  await ensureActivatedExtension(context, target, activatedExtensions, stateStore, {
    host: request.host,
    activationSignal: request.signal,
    contributionPoints,
    locale: context.locale,
    ...(request.logger ? { logger: request.logger } : {}),
    log: (message) => {
      request.logger?.log(`[extension:${target.id}] ${message}`);
    },
  });
}

export async function createExtensionMcpServer<THostApi>(
  context: ExtensionManagementContext,
  activatedExtensions: Map<string, ActivatedExtensionCacheEntry>,
  stateStore: ExtensionStateStore,
  contributionPoints: HostExtensionContributionPointStore,
  request: CreateExtensionMcpServerRequest<THostApi>,
): Promise<HostExtensionMcpServer> {
  const target = await requireEnabledExtension(context, request.extensionId);
  const declared = target.manifest.contributes?.mcp?.some(
    (entry) => entry.name === request.server && entry.transport === "extension",
  );
  if (!declared) {
    throw new Error(`The extension does not host the MCP server: ${request.server}`);
  }
  const entry = await ensureActivatedExtension(context, target, activatedExtensions, stateStore, {
    host: request.host,
    contributionPoints,
    locale: context.locale,
    ...(request.logger ? { logger: request.logger } : {}),
    log: (message) => request.logger?.log(`[extension:${target.id}] ${message}`),
  });
  const factory = entry.activatedExtension?.mcpServers?.[request.server];
  if (!factory) {
    throw new Error(`The extension does not export mcpServers.${request.server}: ${target.id}`);
  }
  return factory({
    host: bindHostForExtension(request.host, target, entry),
    product: EXTENSION_PRODUCT_INFO,
    get locale() {
      return resolveRuntimeLocale(context.locale);
    },
    signal: entry.lifecycle.signal,
    ...(request.providerInstances !== undefined
      ? { providerInstances: request.providerInstances }
      : {}),
  });
}

export async function activateExtensionProvider<THostApi>(
  context: ExtensionManagementContext,
  activatedExtensions: Map<string, ActivatedExtensionCacheEntry>,
  stateStore: ExtensionStateStore,
  contributionPoints: HostExtensionContributionPointStore,
  request: ActivateExtensionProviderRequest<THostApi>,
): Promise<ActivatedExtensionProvider> {
  const target = await requireEnabledExtension(context, request.extensionId);
  const declared = target.manifest.contributes?.providers?.some(
    (entry) => entry.id === request.providerId,
  );
  if (!declared) {
    throw new Error(`The extension does not contribute provider: ${request.providerId}`);
  }
  const entry = await ensureActivatedExtension(context, target, activatedExtensions, stateStore, {
    host: request.host ?? {},
    contributionPoints,
    locale: context.locale,
    ...(request.logger ? { logger: request.logger } : {}),
    log: (message) => request.logger?.log(`[extension:${target.id}] ${message}`),
  });
  const implementation = entry.activatedExtension?.providers?.[request.providerId];
  if (!implementation) {
    throw new Error(`The extension does not export providers.${request.providerId}: ${target.id}`);
  }
  return {
    extension: target,
    implementation,
    lifecycleSignal: entry.lifecycle.signal,
  };
}

export async function openExtensionLink<THostApi>(
  context: ExtensionManagementContext,
  activatedExtensions: Map<string, ActivatedExtensionCacheEntry>,
  stateStore: ExtensionStateStore,
  contributionPoints: HostExtensionContributionPointStore,
  request: InvokeExtensionActionRequest<THostApi> & { url: string; sourceTabId?: string },
): Promise<boolean> {
  const target = await requireInstalledExtension(context, request.extensionId);
  if (!target.enabled) return false;
  const contribution = target.manifest.contributes?.ui?.linkHandlers?.find(
    (item) => item.id === request.actionId,
  );
  if (!contribution || !matchLinkHandlerOrigin(contribution.origins, new URL(request.url))) {
    return false;
  }
  const entry = await ensureActivatedExtension(context, target, activatedExtensions, stateStore, {
    host: request.host,
    contributionPoints,
    locale: context.locale,
    log: (message) => request.logger?.log(message),
  });
  const handler = entry.activatedExtension?.onOpenLink;
  if (!handler) throw new Error(`The extension does not export onOpenLink: ${target.id}`);
  return handler({
    signal: entry.lifecycle.signal,
    extension: entry.runtimeInfo,
    product: EXTENSION_PRODUCT_INFO,
    get locale() {
      return resolveRuntimeLocale(context.locale);
    },
    host: bindHostForExtension(request.host, target, entry),
    contributionPoints: createScopedContributionPointsRegistry(
      contributionPoints,
      entry.lifecycle.signal,
    ),
    apis: entry.apiBindings.accessor,
    actionId: request.actionId,
    url: request.url,
    ...(request.sourceTabId ? { sourceTabId: request.sourceTabId } : {}),
    settings: createSettingsAccessor(target, stateStore),
    secrets: createSecretsAccessor(target, stateStore, entry.lifecycle.signal),
    log: (message) => request.logger?.log(`[extension:${target.id}] ${message}`),
  });
}

export async function invokeExtensionAction<THostApi>(
  context: ExtensionManagementContext,
  activatedExtensions: Map<string, ActivatedExtensionCacheEntry>,
  stateStore: ExtensionStateStore,
  contributionPoints: HostExtensionContributionPointStore,
  request: InvokeExtensionActionRequest<THostApi>,
): Promise<unknown> {
  const target = await requireEnabledExtension(context, request.extensionId);
  const actionId = request.actionId.trim();
  if (!target.manifest.contributes?.authorizations?.some((entry) => entry.action === actionId)) {
    throw new Error(`The extension does not declare the action: ${actionId}`);
  }
  const entry = await ensureActivatedExtension(context, target, activatedExtensions, stateStore, {
    host: request.host,
    contributionPoints,
    locale: context.locale,
    ...(request.logger ? { logger: request.logger } : {}),
    log: (message) => {
      request.logger?.log(`[extension:${target.id}] ${message}`);
    },
  });
  const handler = entry.activatedExtension?.actions?.[actionId];
  if (!handler) {
    throw new Error(`The extension does not export the action: ${actionId}`);
  }
  return handler({
    signal: entry.lifecycle.signal,
    extension: entry.runtimeInfo,
    product: EXTENSION_PRODUCT_INFO,
    get locale() {
      return resolveRuntimeLocale(context.locale);
    },
    host: bindHostForExtension(request.host, target, entry),
    contributionPoints: createScopedContributionPointsRegistry(
      contributionPoints,
      entry.lifecycle.signal,
    ),
    apis: entry.apiBindings.accessor,
    actionId,
    ...(request.params === undefined ? {} : { params: request.params }),
    log: (message) => {
      request.logger?.log(`[extension:${target.id}] ${message}`);
    },
    settings: createSettingsAccessor(target, stateStore),
    secrets: createSecretsAccessor(target, stateStore, entry.lifecycle.signal),
  });
}

export async function invokeExtensionPageRequest<THostApi>(
  context: ExtensionManagementContext,
  activatedExtensions: Map<string, ActivatedExtensionCacheEntry>,
  stateStore: ExtensionStateStore,
  contributionPoints: HostExtensionContributionPointStore,
  request: InvokeExtensionPageRequest<THostApi>,
): Promise<unknown> {
  const { kind } = request;
  const target = await requireEnabledExtension(context, request.extensionId);
  const ui = target.manifest.contributes?.ui;
  const contributions = kind === "tab" ? ui?.tabs : kind === "view" ? ui?.views : ui?.pages;
  const contribution = contributions?.find((entry) => entry.id === request.contributionId);
  if (!contribution) {
    throw new Error(`The extension does not declare the ${kind}: ${request.contributionId}`);
  }
  const entry = await ensureActivatedExtension(context, target, activatedExtensions, stateStore, {
    host: request.host,
    contributionPoints,
    locale: context.locale,
    ...(request.logger ? { logger: request.logger } : {}),
    log: (message) => {
      request.logger?.log(`[extension:${target.id}] ${message}`);
    },
  });
  const handler =
    kind === "tab"
      ? entry.activatedExtension?.onTabRequest
      : kind === "view"
        ? entry.activatedExtension?.onViewRequest
        : entry.activatedExtension?.onPageRequest;
  if (!handler) {
    throw new Error(`The extension does not export a ${kind} request handler: ${target.id}`);
  }
  const signal = request.signal
    ? AbortSignal.any([request.signal, entry.lifecycle.signal])
    : entry.lifecycle.signal;
  signal.throwIfAborted();
  const result = await handler({
    signal,
    extension: entry.runtimeInfo,
    product: EXTENSION_PRODUCT_INFO,
    get locale() {
      return resolveRuntimeLocale(context.locale);
    },
    host: bindHostForExtension(request.host, target, entry),
    contributionPoints: createScopedContributionPointsRegistry(
      contributionPoints,
      entry.lifecycle.signal,
    ),
    apis: entry.apiBindings.accessor,
    contributionId: request.contributionId,
    instanceId: request.instanceId,
    method: request.method,
    context: request.context,
    settings: createSettingsAccessor(target, stateStore),
    secrets: createSecretsAccessor(target, stateStore, signal),
    log: (message) => request.logger?.log(`[extension:${target.id}] ${message}`),
    ...(request.params === undefined ? {} : { params: request.params }),
  });
  signal.throwIfAborted();
  return result;
}

async function prepareExtensionSearch<THostApi>(
  context: ExtensionManagementContext,
  activatedExtensions: Map<string, ActivatedExtensionCacheEntry>,
  stateStore: ExtensionStateStore,
  contributionPoints: HostExtensionContributionPointStore,
  request: QueryExtensionSearchRequest<THostApi> | RunExtensionSearchItemRequest<THostApi>,
): Promise<{
  provider: HostExtensionSearchProvider<unknown>;
  search: HostExtensionSearchContext<THostApi>;
}> {
  const target = await requireEnabledExtension(context, request.extensionId);
  const { contributionId } = request;
  if (!target.manifest.contributes?.ui?.search?.some((entry) => entry.id === contributionId)) {
    throw new Error(`The extension does not declare the search: ${contributionId}`);
  }
  const log = (message: string) => request.logger?.log(`[extension:${target.id}] ${message}`);
  const entry = await ensureActivatedExtension(context, target, activatedExtensions, stateStore, {
    host: request.host,
    contributionPoints,
    locale: context.locale,
    ...(request.logger ? { logger: request.logger } : {}),
    log,
  });
  const provider = entry.activatedExtension?.search?.[contributionId];
  if (!provider) {
    throw new Error(`The extension does not export search.${contributionId}: ${target.id}`);
  }
  const signal =
    "signal" in request
      ? AbortSignal.any([request.signal, entry.lifecycle.signal])
      : entry.lifecycle.signal;
  signal.throwIfAborted();
  return {
    provider,
    search: {
      signal,
      extension: entry.runtimeInfo,
      product: EXTENSION_PRODUCT_INFO,
      get locale() {
        return resolveRuntimeLocale(context.locale);
      },
      host: bindHostForExtension(request.host, target, entry),
      contributionPoints: createScopedContributionPointsRegistry(
        contributionPoints,
        entry.lifecycle.signal,
      ),
      apis: entry.apiBindings.accessor,
      settings: createSettingsAccessor(target, stateStore),
      secrets: createSecretsAccessor(target, stateStore, signal),
      log,
      path: request.path,
      workspaceRoot: request.workspaceRoot,
    },
  };
}

export async function queryExtensionSearch<THostApi>(
  context: ExtensionManagementContext,
  activatedExtensions: Map<string, ActivatedExtensionCacheEntry>,
  stateStore: ExtensionStateStore,
  contributionPoints: HostExtensionContributionPointStore,
  request: QueryExtensionSearchRequest<THostApi>,
): Promise<SpiritSearchResult> {
  // Activation is shared with other callers, and a provider can ignore its signal. An aborted query
  // waits for neither.
  const { provider, search } = await untilAborted(
    request.signal,
    prepareExtensionSearch(context, activatedExtensions, stateStore, contributionPoints, request),
  );
  if (!provider.query) {
    throw new Error(`The extension does not answer search queries: ${request.extensionId}`);
  }
  const result = provider.query(
    Object.assign(search, {
      query: request.query,
      scope: request.scope,
      ...(request.cursor === undefined ? {} : { cursor: request.cursor }),
    }),
  );
  return parseExtensionSearchResult(await untilAborted(search.signal, result));
}

async function untilAborted<T>(signal: AbortSignal, result: Promise<T> | T): Promise<T> {
  let abort = () => {};
  const aborted = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
  });
  if (signal.aborted) abort();
  signal.addEventListener("abort", abort, { once: true });
  try {
    return await Promise.race([result, aborted]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

export async function runExtensionSearchItem<THostApi>(
  context: ExtensionManagementContext,
  activatedExtensions: Map<string, ActivatedExtensionCacheEntry>,
  stateStore: ExtensionStateStore,
  contributionPoints: HostExtensionContributionPointStore,
  request: RunExtensionSearchItemRequest<THostApi>,
): Promise<void> {
  const { provider, search } = await prepareExtensionSearch(
    context,
    activatedExtensions,
    stateStore,
    contributionPoints,
    request,
  );
  await provider.run(Object.assign(search, { id: request.id }));
}

export async function dispatchExtensionEvent<THostApi>(
  context: ExtensionManagementContext,
  activatedExtensions: Map<string, ActivatedExtensionCacheEntry>,
  stateStore: ExtensionStateStore,
  contributionPoints: HostExtensionContributionPointStore,
  request: DispatchExtensionEventRequest<THostApi>,
): Promise<void> {
  const installed = await listInstalledExtensions(context);
  contributionPoints.sync(installed);
  const targetIds = request.targetExtensionIds
    ? new Set(request.targetExtensionIds.map((id) => id.trim()).filter(Boolean))
    : undefined;

  const eligible = installed.filter((extension) => {
    if (!extension.enabled) {
      return false;
    }
    if (targetIds && !targetIds.has(extension.id)) {
      return false;
    }
    if (!extension.manifest.main) {
      return false;
    }
    const activationEvents = extension.manifest.activationEvents ?? [];
    return activationEvents.includes(request.event.type);
  });

  await Promise.allSettled(
    eligible.map(async (extension) => {
      try {
        const activated = await ensureActivatedExtension(
          context,
          extension,
          activatedExtensions,
          stateStore,
          {
            host: request.host,
            contributionPoints,
            locale: context.locale,
            ...(request.logger ? { logger: request.logger } : {}),
            log: (message) => {
              request.logger?.log(`[extension:${extension.id}] ${message}`);
            },
            activationEvent: request.event,
          },
        );
        await activated.onEvent?.(request.event);
      } catch (error) {
        request.logger?.error(`[extension:${extension.id}] event failed`, error);
      }
    }),
  );
}

export async function dispatchExtensionWebViewEvent<THostApi>(
  context: ExtensionManagementContext,
  activatedExtensions: Map<string, ActivatedExtensionCacheEntry>,
  stateStore: ExtensionStateStore,
  contributionPoints: HostExtensionContributionPointStore,
  request: DispatchExtensionWebViewEventRequest<THostApi>,
): Promise<void> {
  const target = await requireEnabledExtension(context, request.event.extensionId);
  const entry = await ensureActivatedExtension(context, target, activatedExtensions, stateStore, {
    host: request.host,
    contributionPoints,
    locale: context.locale,
    ...(request.logger ? { logger: request.logger } : {}),
    log: (message) => {
      request.logger?.log(`[extension:${target.id}] ${message}`);
    },
  });
  await entry.activatedExtension?.onWebViewEvent?.(request.event);
}

export async function collectExtensionSystemPromptContributions<THostApi>(
  context: ExtensionManagementContext,
  activatedExtensions: Map<string, ActivatedExtensionCacheEntry>,
  stateStore: ExtensionStateStore,
  contributionPoints: HostExtensionContributionPointStore,
  request: CollectExtensionSystemPromptContributionsRequest<THostApi>,
): Promise<HostExtensionSystemPromptContribution[]> {
  const installed = await listInstalledExtensions(context);
  contributionPoints.sync(installed);

  const eligible = installed.filter(
    (extension) =>
      extension.enabled &&
      supportsSystemPromptContribution(extension.manifest) &&
      Boolean(extension.manifest.main),
  );

  // Preserve the deterministic sorted order of `installed` via index-ordered Promise.all.
  const results = await Promise.all(
    eligible.map(async (extension): Promise<HostExtensionSystemPromptContribution | undefined> => {
      try {
        const activated = await ensureActivatedExtension(
          context,
          extension,
          activatedExtensions,
          stateStore,
          {
            host: request.host,
            contributionPoints,
            locale: context.locale,
            ...(request.logger ? { logger: request.logger } : {}),
            log: (message) => {
              request.logger?.log(`[extension:${extension.id}] ${message}`);
            },
          },
        );
        const content = await resolveActivatedExtensionSystemPrompt(activated.activatedExtension);
        if (!content) {
          return undefined;
        }
        return {
          extensionId: extension.id,
          extensionName: extension.manifest.displayName,
          content,
        };
      } catch (error) {
        request.logger?.error(`[extension:${extension.id}] collect system prompt failed`, error);
        return undefined;
      }
    }),
  );

  return results.filter(
    (entry): entry is HostExtensionSystemPromptContribution => entry !== undefined,
  );
}

export async function deactivateAllExtensions(
  activatedExtensions: Map<string, ActivatedExtensionCacheEntry>,
): Promise<void> {
  let firstError: unknown;
  for (const id of Array.from(activatedExtensions.keys())) {
    try {
      await deactivateExtensionById(activatedExtensions, id);
    } catch (error) {
      firstError ??= error;
    }
  }
  activatedExtensions.clear();
  if (firstError !== undefined) {
    throw firstError;
  }
}

export async function deactivateExtensionById(
  activatedExtensions: Map<string, ActivatedExtensionCacheEntry>,
  id: string,
  visiting = new Set<string>(),
): Promise<void> {
  const normalizedId = id.trim();
  if (!normalizedId || visiting.has(normalizedId)) {
    return;
  }
  const entry = activatedExtensions.get(normalizedId);
  if (!entry) {
    return;
  }
  if (entry.deactivation) {
    await entry.deactivation;
    return;
  }

  entry.deactivating = true;
  visiting.add(normalizedId);
  const runDeactivation = (async () => {
    let firstError: unknown;
    try {
      // Drain active dependents until none remain so teardown runs strictly in reverse
      // topological order even when concurrent activations or teardowns overlap.
      while (entry.dependents.size > 0) {
        const pendingDependents = Array.from(entry.dependents).filter(
          (dependentId) => !visiting.has(dependentId),
        );
        if (pendingDependents.length === 0) {
          break;
        }
        for (const dependentId of pendingDependents) {
          try {
            const dependent = activatedExtensions.get(dependentId);
            if (dependent && detachOptionalBindings(dependent, entry)) {
              continue;
            }
            await deactivateExtensionById(activatedExtensions, dependentId, visiting);
          } catch (error) {
            firstError ??= error;
          } finally {
            entry.dependents.delete(dependentId);
          }
        }
      }

      // Abort before dispose() (so apis.resolve() rejects with AbortError), while keeping
      // consumedApis intact until dispose() finishes so dependents can read apis.get()/getVersion().
      entry.lifecycle.abort();
      try {
        await entry.dispose?.();
      } catch (error) {
        firstError ??= error;
      }
    } finally {
      detachConsumedApis(entry);
      entry.dependents.clear();
      if (activatedExtensions.get(normalizedId) === entry) {
        activatedExtensions.delete(normalizedId);
      }
      visiting.delete(normalizedId);
    }
    if (firstError !== undefined) {
      throw firstError;
    }
  })();
  entry.deactivation = runDeactivation;
  await runDeactivation;
}

function notifyApiWatchers(entry: ActivatedExtensionCacheEntry, apiId: string, api: unknown): void {
  const watchers = entry.apiWatchers.get(apiId);
  if (!watchers || entry.deactivating) return;
  // A listener can unsubscribe or subscribe another watcher while receiving this change.
  const listeners = [...watchers];
  for (const listener of listeners) {
    if (watchers.has(listener)) listener(api);
  }
}

/** A single required binding to this provider still requires ordered teardown. */
function detachOptionalBindings(
  consumer: ActivatedExtensionCacheEntry,
  provider: ActivatedExtensionCacheEntry,
): boolean {
  const bindings = [...consumer.consumedApis].filter(([, api]) => api.providerEntry === provider);
  if (bindings.some(([, api]) => !api.optional)) return false;
  for (const [apiId, api] of bindings) {
    consumer.consumedApis.delete(apiId);
    api.scope?.abort();
  }
  for (const [apiId] of bindings) notifyApiWatchers(consumer, apiId, undefined);
  return true;
}

function detachConsumedApis(consumerEntry: ActivatedExtensionCacheEntry): void {
  for (const resolved of consumerEntry.consumedApis.values()) {
    resolved.scope?.abort();
    resolved.providerEntry.dependents.delete(consumerEntry.id);
  }
  consumerEntry.consumedApis.clear();
  consumerEntry.apiWatchers.clear();
}

function bindConsumedApi(
  consumerEntry: ActivatedExtensionCacheEntry,
  apiId: string,
  providerEntry: ActivatedExtensionCacheEntry,
  version: string,
  exported: unknown,
  optional: boolean,
): unknown {
  if (consumerEntry.deactivating || consumerEntry.lifecycle.signal.aborted) {
    consumerEntry.lifecycle.signal.throwIfAborted();
    throw new Error(`Extension "${consumerEntry.id}" is being deactivated.`);
  }
  if (providerEntry.deactivating || providerEntry.lifecycle.signal.aborted) {
    providerEntry.lifecycle.signal.throwIfAborted();
    throw new Error(`Extension "${providerEntry.id}" is being deactivated.`);
  }
  const previous = consumerEntry.consumedApis.get(apiId);
  // Two resolves can await the same activation. Keep a single binding and
  // registration even if both continuations resume in the same microtask turn.
  if (previous) return previous.api;
  const factory = scopedApiFactories.get(exported as object);
  const scope = factory ? new AbortController() : undefined;
  let api = exported;
  if (factory && scope) {
    try {
      api = factory(
        Object.freeze({
          extensionId: consumerEntry.id,
          signal: AbortSignal.any([
            scope.signal,
            consumerEntry.lifecycle.signal,
            providerEntry.lifecycle.signal,
          ]),
        }),
      );
      if (api === undefined) throw new Error(`Scoped extension API "${apiId}" returned undefined.`);
    } catch (error) {
      scope.abort();
      throw error;
    }
  }
  consumerEntry.consumedApis.set(apiId, {
    providerId: providerEntry.id,
    providerEntry,
    optional,
    ...(scope ? { scope } : {}),
    version,
    api,
  });
  providerEntry.dependents.add(consumerEntry.id);
  notifyApiWatchers(consumerEntry, apiId, api);
  return api;
}

function assertDeclaredConsume(
  target: HostInstalledExtension,
  apiId: string,
): HostExtensionConsumeDeclaration {
  const consumes = target.manifest.consumes;
  if (!consumes || !Object.prototype.hasOwnProperty.call(consumes, apiId)) {
    throw new Error(
      `Extension "${target.id}" cannot access undeclared extension API "${apiId}". Declare it under manifest.consumes.`,
    );
  }
  return consumes[apiId]!;
}

function getLiveResolvedConsumedApi(
  entry: ActivatedExtensionCacheEntry,
  apiId: string,
  activatedExtensions: Map<string, ActivatedExtensionCacheEntry>,
): ResolvedConsumedExtensionApi | undefined {
  const resolved = entry.consumedApis.get(apiId);
  if (!resolved) {
    return undefined;
  }
  const provider = activatedExtensions.get(resolved.providerId);
  if (provider !== resolved.providerEntry || provider.lifecycle.signal.aborted) {
    return undefined;
  }
  return resolved;
}

function findActivatingDependencyCycle(
  startId: string,
  activatingStack: readonly string[],
  activatedExtensions: Map<string, ActivatedExtensionCacheEntry>,
): string[] | undefined {
  const visited = new Set<string>();
  const dfs = (currentId: string, path: string[]): string[] | undefined => {
    if (visited.has(currentId)) {
      return undefined;
    }
    visited.add(currentId);
    const current = activatedExtensions.get(currentId);
    if (!current || current.activationSettled) {
      return undefined;
    }
    for (const nextId of current.activatingDependencies) {
      const cycleIndex = activatingStack.indexOf(nextId);
      if (cycleIndex >= 0) {
        return [...activatingStack.slice(cycleIndex), ...path, nextId];
      }
      const nested = dfs(nextId, [...path, nextId]);
      if (nested) {
        return nested;
      }
    }
    return undefined;
  };
  return dfs(startId, [startId]);
}

function selectApiProvider(
  installed: readonly HostInstalledExtension[],
  apiId: string,
  range: string,
  consumerId?: string,
  optional = false,
): HostInstalledExtension | undefined {
  const allProviders = installed.filter(
    (candidate) =>
      candidate.enabled &&
      !candidate.loadError &&
      candidate.id !== consumerId &&
      candidate.manifest.exports !== undefined &&
      Object.prototype.hasOwnProperty.call(candidate.manifest.exports, apiId),
  );

  const compatibleProviders = allProviders
    .filter((candidate) => satisfiesSemverRange(candidate.manifest.exports![apiId]!.version, range))
    .sort((left, right) => {
      const byVersion = compareMarketplaceVersions(
        parseMarketplaceVersion(right.manifest.exports![apiId]!.version),
        parseMarketplaceVersion(left.manifest.exports![apiId]!.version),
      );
      if (byVersion !== 0) {
        return byVersion;
      }
      return left.id.localeCompare(right.id, "en");
    });

  if (compatibleProviders.length === 0) {
    if (!consumerId || optional) {
      return undefined;
    }
    if (allProviders.length === 0) {
      throw new Error(
        `Missing required extension API "${apiId}" (range "${range}") for extension "${consumerId}".`,
      );
    }
    const available = allProviders
      .map((provider) => `${provider.id}@${provider.manifest.exports![apiId]!.version}`)
      .sort((left, right) => left.localeCompare(right, "en"))
      .join(", ");
    throw new Error(
      `Incompatible version for required extension API "${apiId}" (required "${range}", available: ${available}) for extension "${consumerId}".`,
    );
  }

  return compatibleProviders[0];
}

/** Resolve a plain export for an internal host command, without fabricating an extension identity. */
export async function resolveHostApi<T>(
  context: ExtensionManagementContext,
  activatedExtensions: Map<string, ActivatedExtensionCacheEntry>,
  stateStore: ExtensionStateStore,
  contributionPoints: HostExtensionContributionPointStore,
  apiId: string,
  range: string,
  host: unknown,
): Promise<T | undefined> {
  const provider = selectApiProvider(await listInstalledExtensions(context), apiId, range);
  if (!provider) return undefined;
  const entry = await ensureActivatedExtension(context, provider, activatedExtensions, stateStore, {
    host,
    contributionPoints,
    locale: context.locale,
    ...(context.logger ? { logger: context.logger } : {}),
    log: (message) => context.logger?.log(`[extension:${provider.id}] ${message}`),
  });
  const api = entry.activatedExtension?.exports?.[apiId];
  return scopedApiFactories.has(api as object) ? undefined : (api as T | undefined);
}

/** Called after the new contribution set is visible so late registrations see their own entries. */
export async function refreshWatchedApis(
  activatedExtensions: Map<string, ActivatedExtensionCacheEntry>,
  installed: readonly HostInstalledExtension[],
  signal?: AbortSignal,
): Promise<void> {
  const consumers = [...activatedExtensions.values()];
  for (const entry of consumers) {
    if (signal?.aborted) return;
    if (entry.deactivating) continue;
    if (!entry.activationSettled) {
      // A catalog change may arrive between resolving dependencies and the consumer
      // subscribing. Waiting for the activation here could deadlock a nested install.
      entry.pendingApiRefresh = { signal };
      continue;
    }
    await refreshMissingBindings(entry, signal, installed);
  }
}

async function refreshMissingBindings(
  entry: ActivatedExtensionCacheEntry,
  signal?: AbortSignal,
  installed?: readonly HostInstalledExtension[],
): Promise<void> {
  const subscriptions = [...entry.apiWatchers.keys()];
  for (const apiId of subscriptions) {
    if (signal?.aborted) return;
    if (entry.deactivating || entry.consumedApis.has(apiId)) continue;
    if (installed && !installed.some((item) => item.enabled && item.manifest.exports?.[apiId]))
      continue;
    await entry.apiBindings.resolve(apiId, signal).catch(() => {
      // A consumer may disappear or a cycle may be detected during this refresh.
      // Optional integrations must not break the extension management operation.
    });
  }
}

async function resolveSingleConsumedApi<THostApi>(
  context: ExtensionManagementContext,
  consumerTarget: HostInstalledExtension,
  consumerEntry: ActivatedExtensionCacheEntry,
  apiId: string,
  consumeDecl: HostExtensionConsumeDeclaration,
  activatedExtensions: Map<string, ActivatedExtensionCacheEntry>,
  stateStore: ExtensionStateStore,
  options: {
    activationSignal?: AbortSignal | undefined;
    host: THostApi;
    contributionPoints: HostExtensionContributionPointStore;
    locale?: ExtensionManagementContext["locale"];
    logger?: Pick<Console, "error" | "log">;
  },
  activatingStack: readonly string[],
  preselectedProvider?: HostInstalledExtension,
): Promise<unknown> {
  const chosen =
    preselectedProvider ??
    selectApiProvider(
      await listInstalledExtensions(context),
      apiId,
      consumeDecl.range,
      consumerTarget.id,
      consumeDecl.optional,
    );
  consumerEntry.lifecycle.signal.throwIfAborted();
  if (!chosen) return undefined;
  const chosenVersion = chosen.manifest.exports![apiId]!.version;
  const depCounts =
    consumerEntry.activatingDependencyCounts ??
    (consumerEntry.activatingDependencyCounts = new Map<string, number>());
  depCounts.set(chosen.id, (depCounts.get(chosen.id) ?? 0) + 1);
  consumerEntry.activatingDependencies.add(chosen.id);
  try {
    const providerEntry = await ensureActivatedExtension(
      context,
      chosen,
      activatedExtensions,
      stateStore,
      {
        host: options.host,
        activationSignal: options.activationSignal,
        contributionPoints: options.contributionPoints,
        locale: options.locale,
        ...(options.logger ? { logger: options.logger } : {}),
        log: (message) => options.logger?.log(`[extension:${chosen.id}] ${message}`),
      },
      activatingStack,
    );
    const runtimeExports = providerEntry.activatedExtension?.exports;
    if (
      !runtimeExports ||
      !Object.prototype.hasOwnProperty.call(runtimeExports, apiId) ||
      runtimeExports[apiId] === undefined
    ) {
      throw new Error(
        `Extension "${chosen.id}" declares exported API "${apiId}" in its manifest, but activate() did not return exports["${apiId}"].`,
      );
    }
    return bindConsumedApi(
      consumerEntry,
      apiId,
      providerEntry,
      chosenVersion,
      runtimeExports[apiId],
      consumeDecl.optional,
    );
  } catch (error) {
    if (
      error instanceof CircularExtensionDependencyError ||
      options.activationSignal?.aborted ||
      consumerEntry.deactivating ||
      consumerEntry.lifecycle.signal.aborted
    ) {
      throw error;
    }
    if (consumeDecl.optional) {
      options.logger?.error(
        `[extension:${consumerTarget.id}] optional dependency "${apiId}" from "${chosen.id}" failed to activate`,
        error,
      );
      return undefined;
    }
    throw error;
  } finally {
    const remaining = (depCounts.get(chosen.id) ?? 1) - 1;
    if (remaining <= 0) {
      depCounts.delete(chosen.id);
      consumerEntry.activatingDependencies.delete(chosen.id);
    } else {
      depCounts.set(chosen.id, remaining);
    }
  }
}

function createApiBindings<THostApi>(
  context: ExtensionManagementContext,
  target: HostInstalledExtension,
  entry: ActivatedExtensionCacheEntry,
  activatedExtensions: Map<string, ActivatedExtensionCacheEntry>,
  stateStore: ExtensionStateStore,
  options: {
    activationSignal?: AbortSignal | undefined;
    host: THostApi;
    contributionPoints: HostExtensionContributionPointStore;
    locale?: ExtensionManagementContext["locale"];
    logger?: Pick<Console, "error" | "log">;
  },
): ActivatedExtensionCacheEntry["apiBindings"] {
  const accessor: HostExtensionApisAccessor = {
    scoped(create) {
      const token = Object.freeze({});
      scopedApiFactories.set(token, create);
      return token;
    },
    watch<T>(apiId: string, listener: (api: T | undefined) => void) {
      assertDeclaredConsume(target, apiId);
      if (entry.deactivating || entry.lifecycle.signal.aborted) return () => {};
      const watchers = entry.apiWatchers.get(apiId) ?? new Set<(api: unknown) => void>();
      entry.apiWatchers.set(apiId, watchers);
      const logFailure = (error: unknown): void => {
        options.logger?.error(`[extension:${target.id}] watch("${apiId}") failed`, error);
      };
      const emit = (api: unknown) => {
        try {
          void Promise.resolve(listener(api as T | undefined)).catch(logFailure);
        } catch (error) {
          logFailure(error);
        }
      };
      watchers.add(emit);
      const current = getLiveResolvedConsumedApi(entry, apiId, activatedExtensions);
      emit(current?.api);
      if (!current && entry.activationSettled) void resolve(apiId).catch(logFailure);
      return () => {
        if (watchers.delete(emit) && watchers.size === 0) entry.apiWatchers.delete(apiId);
      };
    },
    get<T = unknown>(apiId: string): T | undefined {
      assertDeclaredConsume(target, apiId);
      const resolved = getLiveResolvedConsumedApi(entry, apiId, activatedExtensions);
      return resolved ? (resolved.api as T) : undefined;
    },
    getVersion(apiId: string): string | undefined {
      assertDeclaredConsume(target, apiId);
      const resolved = getLiveResolvedConsumedApi(entry, apiId, activatedExtensions);
      return resolved?.version;
    },
    resolve<T = unknown>(apiId: string): Promise<T | undefined> {
      return resolve<T>(apiId, entry.activationSettled ? undefined : options.activationSignal);
    },
  };
  async function resolve<T = unknown>(
    apiId: string,
    activationSignal?: AbortSignal,
  ): Promise<T | undefined> {
    const consumeDecl = assertDeclaredConsume(target, apiId);
    entry.lifecycle.signal.throwIfAborted();
    if (entry.deactivating) {
      throw new Error(`Extension "${target.id}" is being deactivated.`);
    }
    const existing = getLiveResolvedConsumedApi(entry, apiId, activatedExtensions);
    if (existing) {
      return existing.api as T;
    }
    const liveStack = liveActivationStack(activatedExtensions);
    const stack = liveStack
      ? liveStack[liveStack.length - 1] === target.id
        ? liveStack
        : [...liveStack, target.id]
      : (entry.currentActivationStack ?? [target.id]);
    const api = await resolveSingleConsumedApi(
      context,
      target,
      entry,
      apiId,
      consumeDecl,
      activatedExtensions,
      stateStore,
      { ...options, activationSignal },
      stack,
    );
    return api as T | undefined;
  }
  return { accessor, resolve };
}

type BindableExtensionHost = Partial<SpiritDesktopActionHost> & {
  boundExtensionId?: string;
  forExtension?: (extensionId: string) => unknown;
};

/** Never hand out the host's rebinding hook or a background handle that outlives its activation. */
function bindHostForExtension<THostApi>(
  host: THostApi,
  target: HostInstalledExtension,
  entry: ActivatedExtensionCacheEntry,
): THostApi {
  const signal = entry.lifecycle.signal;
  const candidate = host as BindableExtensionHost;
  const bound =
    candidate &&
    candidate.boundExtensionId !== target.id &&
    typeof candidate.forExtension === "function"
      ? (candidate.forExtension(target.id) as BindableExtensionHost)
      : candidate;
  if (!bound || typeof bound !== "object") return bound as THostApi;

  const capabilities = target.manifest.requestedCapabilities ?? [];
  const denyWorkspaces = bound.workspaces && !capabilities.includes("workspaces");
  const denySessions = bound.sessions && !capabilities.includes("sessions");
  if (
    !("forExtension" in bound) &&
    !denyWorkspaces &&
    !denySessions &&
    !bound.models &&
    !bound.storage &&
    !bound.notifications &&
    !bound.pages &&
    !bound.background
  )
    return bound as THostApi;
  const { forExtension: _forExtension, ...scoped } = bound;
  const deny = (capability: string): never => {
    throw new Error(`Extension "${target.id}" must declare the "${capability}" capability.`);
  };
  if (denyWorkspaces) {
    scoped.workspaces = {
      list: async () => deny("workspaces"),
      onChange: () => deny("workspaces"),
    };
  }
  if (denySessions) {
    scoped.sessions = {
      get: async () => deny("sessions"),
      moveWorkspace: async () => deny("sessions"),
      setThreadTitle: async () => deny("sessions"),
      createThread: async () => deny("sessions"),
      messageTarget: async () => deny("sessions"),
      sendMessage: async () => deny("sessions"),
    };
  }
  if (bound.models) {
    const models = bound.models;
    scoped.models = {
      async invoke(sessionId, callToken) {
        signal.throwIfAborted();
        if (!capabilities.includes("models")) deny("models");
        if (!capabilities.includes("sessions")) deny("sessions");
        if (!target.manifest.contributes?.modelCapabilities?.length) {
          throw new Error("The extension does not contribute a model capability.");
        }
        return models.invoke(sessionId, callToken);
      },
      async list(sessionId) {
        signal.throwIfAborted();
        if (!capabilities.includes("models")) deny("models");
        if (sessionId === undefined) return models.list();
        if (!capabilities.includes("sessions")) deny("sessions");
        if (typeof sessionId !== "string" || !sessionId.trim())
          throw new Error("Invalid session ID.");
        return models.list(sessionId.trim());
      },
      async getSessionModel(sessionId) {
        signal.throwIfAborted();
        if (!capabilities.includes("models")) deny("models");
        if (!capabilities.includes("sessions")) deny("sessions");
        if (typeof sessionId !== "string" || !sessionId.trim())
          throw new Error("Invalid session ID.");
        return models.getSessionModel(sessionId.trim());
      },
    };
  }
  if (bound.pages) {
    const pages = bound.pages;
    scoped.pages = {
      emit(event, params) {
        if (!capabilities.includes("ui")) deny("ui");
        // Optional consumers can unregister before the provider's signal aborts.
        // Do not send page requests back to an extension already being torn down.
        if (!entry.deactivating && !signal.aborted) pages.emit(event, params);
      },
    };
  }
  if (bound.storage) {
    const storage = bound.storage;
    scoped.storage = {
      getDataDirectory() {
        signal.throwIfAborted();
        if (!capabilities.includes("storage")) deny("storage");
        return storage.getDataDirectory();
      },
    };
  }
  if (bound.notifications) {
    const notifications = bound.notifications;
    scoped.notifications = {
      async show(notification) {
        signal.throwIfAborted();
        if (!capabilities.includes("notifications")) deny("notifications");
        if (
          typeof notification?.title !== "string" ||
          !notification.title.trim() ||
          typeof notification.tag !== "string" ||
          !notification.tag.trim() ||
          (notification.body !== undefined && typeof notification.body !== "string") ||
          (notification.sessionId !== undefined &&
            (typeof notification.sessionId !== "string" || !notification.sessionId.trim())) ||
          (notification.page?.route !== undefined && typeof notification.page.route !== "string")
        ) {
          throw new Error("Invalid notification.");
        }
        if (notification.sessionId && !capabilities.includes("sessions")) deny("sessions");
        const page = notification.page;
        if (
          page &&
          !target.manifest.contributes?.ui?.pages?.some((item) => item.id === page.contributionId)
        ) {
          throw new Error("Notification target must be a declared page.");
        }
        return notifications.show(notification);
      },
    };
  }
  if (bound.background) {
    const background = bound.background;
    scoped.background = {
      async start(request) {
        signal.throwIfAborted();
        if (!capabilities.includes("background-sessions")) deny("background-sessions");
        return background.start({
          ...request,
          signal: request.signal ? AbortSignal.any([signal, request.signal]) : signal,
        });
      },
      keepAlive() {
        signal.throwIfAborted();
        if (!capabilities.includes("background-sessions")) deny("background-sessions");
        const release = background.keepAlive();
        let released = false;
        const dispose = () => {
          if (released) return;
          released = true;
          signal.removeEventListener("abort", dispose);
          release();
        };
        signal.addEventListener("abort", dispose, { once: true });
        return dispose;
      },
    };
  }
  return scoped as THostApi;
}

// A caller joining someone else's activation may stop waiting without aborting
// the shared owner. This also lets shutdown drain its own startup requests.
async function waitForSharedActivation(
  activation: Promise<void> | undefined,
  signal: AbortSignal | undefined,
): Promise<void> {
  if (!signal || !activation) return activation;
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    void activation.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

async function ensureActivatedExtension<THostApi>(
  context: ExtensionManagementContext,
  target: HostInstalledExtension,
  activatedExtensions: Map<string, ActivatedExtensionCacheEntry>,
  stateStore: ExtensionStateStore,
  options: {
    activationSignal?: AbortSignal | undefined;
    host: THostApi;
    contributionPoints: HostExtensionContributionPointStore;
    locale?: ExtensionManagementContext["locale"];
    logger?: Pick<Console, "error" | "log">;
    log: (message: string) => void;
    activationEvent?: HostExtensionEvent;
  },
  activatingStack: readonly string[] = [],
): Promise<ActivatedExtensionCacheEntry> {
  options.activationSignal?.throwIfAborted();
  if (!options.contributionPoints.initialized) {
    options.contributionPoints.sync(await listInstalledExtensions(context));
  }
  const inheritedStack = liveActivationStack(activatedExtensions);
  const effectiveStack = activatingStack.length > 0 ? activatingStack : (inheritedStack ?? []);

  if (effectiveStack.includes(target.id)) {
    const cycleStart = effectiveStack.indexOf(target.id);
    const cyclePath = [...effectiveStack.slice(cycleStart), target.id].join(" -> ");
    throw new CircularExtensionDependencyError(
      `Circular extension dependency detected: ${cyclePath}`,
    );
  }

  while (true) {
    options.activationSignal?.throwIfAborted();
    const cached = activatedExtensions.get(target.id);
    if (!cached) {
      break;
    }
    if (cached.deactivating) {
      await cached.deactivation?.catch(() => undefined);
      if (cached.installedAtUnixMs === target.installedAtUnixMs) {
        cached.lifecycle.signal.throwIfAborted();
        throw new Error(`Extension "${target.id}" was deactivated during activation.`);
      }
      continue;
    }
    if (cached.installedAtUnixMs === target.installedAtUnixMs) {
      if (!cached.activationSettled && effectiveStack.length > 0) {
        const cycle = findActivatingDependencyCycle(cached.id, effectiveStack, activatedExtensions);
        if (cycle) {
          throw new CircularExtensionDependencyError(
            `Circular extension dependency detected: ${cycle.join(" -> ")}`,
          );
        }
      }
      await waitForSharedActivation(cached.activation, options.activationSignal);
      options.activationSignal?.throwIfAborted();
      if (cached.deactivating || activatedExtensions.get(target.id) !== cached) {
        cached.lifecycle.signal.throwIfAborted();
        continue;
      }
      cached.lifecycle.signal.throwIfAborted();
      return cached;
    }
    await deactivateExtensionById(activatedExtensions, target.id);
  }
  const mainEntry = target.manifest.main;
  if (!mainEntry)
    throw new Error(`The extension does not declare main and cannot execute: ${target.id}`);
  const mainFilePath = path.join(target.directoryPath, ...mainEntry.split("/"));
  if (!existsSync(mainFilePath))
    throw new Error(`The extension main file does not exist: ${mainEntry}`);

  const nextStack = [...effectiveStack, target.id];
  const entry: ActivatedExtensionCacheEntry = {
    id: target.id,
    installedAtUnixMs: target.installedAtUnixMs,
    activationEvents: target.manifest.activationEvents ?? [],
    runtimeInfo: createRuntimeInfo(target),
    lifecycle: new AbortController(),
    activationSettled: false,
    deactivating: false,
    activatingDependencies: new Set<string>(),
    currentActivationStack: nextStack,
    consumedApis: new Map<string, ResolvedConsumedExtensionApi>(),
    apiWatchers: new Map(),
    dependents: new Set<string>(),
    apiBindings: undefined as unknown as ActivatedExtensionCacheEntry["apiBindings"],
  };
  entry.apiBindings = createApiBindings(context, target, entry, activatedExtensions, stateStore, {
    host: options.host,
    activationSignal: options.activationSignal,
    contributionPoints: options.contributionPoints,
    locale: options.locale,
    ...(options.logger ? { logger: options.logger } : {}),
  });

  // Publish the lifetime before awaiting module activation so disable/remove can cancel it.
  activatedExtensions.set(target.id, entry);
  const abortActivation = () => {
    if (!entry.activationSettled) entry.lifecycle.abort(options.activationSignal?.reason);
  };
  options.activationSignal?.addEventListener("abort", abortActivation, { once: true });
  entry.activation = activationStackStorage.run(nextStack, async () => {
    if (target.manifest.consumes) {
      const consumeEntries = Object.entries(target.manifest.consumes);
      if (consumeEntries.length > 0) {
        entry.lifecycle.signal.throwIfAborted();
        const installedSnapshot = await listInstalledExtensions(context);
        entry.lifecycle.signal.throwIfAborted();
        // Validate and select all providers synchronously before activating any in parallel,
        // so missing or incompatible required dependencies never activate unrelated siblings.
        const selectedConsumes = consumeEntries
          .map(([apiId, consumeDecl]) => ({
            apiId,
            consumeDecl,
            provider: selectApiProvider(
              installedSnapshot,
              apiId,
              consumeDecl.range,
              target.id,
              consumeDecl.optional,
            ),
          }))
          .filter(
            (
              item,
            ): item is {
              apiId: string;
              consumeDecl: HostExtensionConsumeDeclaration;
              provider: HostInstalledExtension;
            } => item.provider !== undefined,
          );
        await Promise.all(
          selectedConsumes.map(async ({ apiId, consumeDecl, provider }) => {
            entry.lifecycle.signal.throwIfAborted();
            await resolveSingleConsumedApi(
              context,
              target,
              entry,
              apiId,
              consumeDecl,
              activatedExtensions,
              stateStore,
              {
                host: options.host,
                activationSignal: options.activationSignal,
                contributionPoints: options.contributionPoints,
                locale: options.locale,
                ...(options.logger ? { logger: options.logger } : {}),
              },
              nextStack,
              provider,
            );
          }),
        );
      }
    }

    entry.lifecycle.signal.throwIfAborted();
    const activated = await activateExtension(target, mainFilePath, {
      host: bindHostForExtension(options.host, target, entry),
      contributionPoints: createScopedContributionPointsRegistry(
        options.contributionPoints,
        entry.lifecycle.signal,
      ),
      apis: entry.apiBindings.accessor,
      locale: options.locale,
      ...(options.logger ? { logger: options.logger } : {}),
      log: options.log,
      signal: entry.lifecycle.signal,
      settings: createSettingsAccessor(target, stateStore),
      secrets: createSecretsAccessor(target, stateStore, entry.lifecycle.signal),
      ...(options.activationEvent ? { activationEvent: options.activationEvent } : {}),
    });
    if (entry.lifecycle.signal.aborted) {
      await activated?.dispose?.();
      entry.lifecycle.signal.throwIfAborted();
    }
    if (target.manifest.exports) {
      const runtimeExports = activated?.exports;
      for (const apiId of Object.keys(target.manifest.exports)) {
        if (
          !runtimeExports ||
          !Object.prototype.hasOwnProperty.call(runtimeExports, apiId) ||
          runtimeExports[apiId] === undefined
        ) {
          entry.lifecycle.abort();
          try {
            await activated?.dispose?.();
          } catch (disposeError) {
            options.logger?.error(
              `[extension:${target.id}] dispose failed after missing declared export "${apiId}"`,
              disposeError,
            );
          }
          throw new Error(
            `Extension "${target.id}" declares exported API "${apiId}" in its manifest, but activate() did not return exports["${apiId}"].`,
          );
        }
      }
    }
    if (activated) entry.activatedExtension = activated;
    if (activated?.onEvent) entry.onEvent = activated.onEvent;
    if (activated?.dispose) entry.dispose = activated.dispose;
    entry.activationSettled = true;
    entry.currentActivationStack = undefined;
  });
  try {
    await entry.activation;
    if (target.manifest.exports && !entry.lifecycle.signal.aborted) {
      // A provider can recover on direct activation without a catalog change.
      // Do not await consumers here: one may still be waiting for this provider.
      activationStackStorage.exit(() => {
        void refreshWatchedApis(activatedExtensions, [target], options.activationSignal);
      });
    }
    if (entry.pendingApiRefresh) {
      const { signal } = entry.pendingApiRefresh;
      delete entry.pendingApiRefresh;
      // Either the catalog refresh or the startup waiting for this catch-up can end first.
      const activationSignal = options.activationSignal;
      await refreshMissingBindings(
        entry,
        signal && activationSignal
          ? AbortSignal.any([signal, activationSignal])
          : (signal ?? activationSignal),
      );
    }
    return entry;
  } catch (error) {
    entry.activationSettled = true;
    entry.currentActivationStack = undefined;
    entry.activatingDependencies.clear();
    entry.activatingDependencyCounts?.clear();
    detachConsumedApis(entry);
    entry.lifecycle.abort();
    if (activatedExtensions.get(target.id) === entry) activatedExtensions.delete(target.id);
    throw error;
  } finally {
    options.activationSignal?.removeEventListener("abort", abortActivation);
  }
}

function createRuntimeInfo(target: HostInstalledExtension): HostExtensionRuntimeInfo {
  return {
    id: target.id,
    name: target.manifest.displayName,
    version: target.manifest.version,
    directoryPath: target.directoryPath,
    manifestPath: target.manifestPath,
    main: target.manifest.main ?? "",
  };
}

async function resolveActivatedExtensionSystemPrompt(
  activated: HostActivatedExtension | undefined,
): Promise<string | undefined> {
  if (!activated) {
    return undefined;
  }

  if (typeof activated.getSystemPrompt === "function") {
    const dynamicPrompt = await activated.getSystemPrompt();
    const normalizedDynamicPrompt = dynamicPrompt?.trim();
    return normalizedDynamicPrompt ? normalizedDynamicPrompt : undefined;
  }

  const staticPrompt = activated.systemPrompt?.trim();
  return staticPrompt ? staticPrompt : undefined;
}

function supportsSystemPromptContribution(manifest: HostExtensionManifest): boolean {
  return manifest.requestedCapabilities?.includes("system-prompt") === true;
}

async function activateExtension<THostApi>(
  target: HostInstalledExtension,
  mainFilePath: string,
  options: {
    host: THostApi;
    contributionPoints: HostExtensionContributionPointsRegistry;
    apis: HostExtensionApisAccessor;
    locale?: ExtensionManagementContext["locale"];
    signal: AbortSignal;
    logger?: Pick<Console, "error" | "log">;
    log: (message: string) => void;
    settings: HostExtensionSettingsAccessor;
    secrets: HostExtensionSecretsAccessor;
    activationEvent?: HostExtensionEvent;
  },
): Promise<HostActivatedExtension | undefined> {
  const loadedModule = await loadExtensionModule(target, mainFilePath, options.logger);
  options.signal.throwIfAborted();
  const activate = resolveActivateHandler<THostApi>(loadedModule);
  if (!activate) {
    throw new Error(
      `Extension ${target.manifest.displayName} does not export activate; export activate(context) or a default export of that function.`,
    );
  }

  try {
    const activationResult = await activate({
      extension: {
        id: target.id,
        name: target.manifest.displayName,
        version: target.manifest.version,
        directoryPath: target.directoryPath,
        manifestPath: target.manifestPath,
        main: target.manifest.main ?? "",
      },
      product: EXTENSION_PRODUCT_INFO,
      get locale() {
        return resolveRuntimeLocale(options.locale);
      },
      host: options.host,
      contributionPoints: options.contributionPoints,
      apis: options.apis,
      signal: options.signal,
      log: options.log,
      settings: options.settings,
      secrets: options.secrets,
      ...(options.activationEvent ? { activationEvent: options.activationEvent } : {}),
    });

    return resolveActivatedExtension(activationResult) ?? resolveActivatedExtension(loadedModule);
  } catch (error) {
    if (error instanceof CircularExtensionDependencyError) {
      throw error;
    }
    options.logger?.error(`[extension:${target.id}] activate failed`, error);
    throw new Error(
      `Failed to execute extension: ${target.manifest.displayName} (${error instanceof Error ? error.message : String(error)})`,
      { cause: error },
    );
  }
}

async function loadExtensionModule(
  target: HostInstalledExtension,
  mainFilePath: string,
  logger?: Pick<Console, "error" | "log">,
): Promise<unknown> {
  try {
    const mainModuleUrl = pathToFileURL(mainFilePath);
    mainModuleUrl.searchParams.set("ts", `${target.installedAtUnixMs}`);
    return await import(mainModuleUrl.href);
  } catch (error) {
    logger?.error(`[extension:${target.id}] load failed`, error);
    throw new Error(
      `Failed to load extension: ${target.manifest.displayName} (${error instanceof Error ? error.message : String(error)})`,
      { cause: error },
    );
  }
}

function resolveActivatedExtension(value: unknown): HostActivatedExtension | undefined {
  if (!isRecord(value)) {
    return undefined;
  }

  const actions = resolveActivatedExtensionActions(value.actions);
  const systemPrompt =
    typeof value.systemPrompt === "string" && value.systemPrompt.trim()
      ? value.systemPrompt
      : undefined;
  const getSystemPrompt =
    typeof value.getSystemPrompt === "function"
      ? (value.getSystemPrompt as HostActivatedExtension["getSystemPrompt"])
      : undefined;
  const onEvent = typeof value.onEvent === "function" ? value.onEvent : undefined;
  const onPageRequest = typeof value.onPageRequest === "function" ? value.onPageRequest : undefined;
  const onViewRequest = typeof value.onViewRequest === "function" ? value.onViewRequest : undefined;
  const onOpenLink = typeof value.onOpenLink === "function" ? value.onOpenLink : undefined;
  const onTabRequest = typeof value.onTabRequest === "function" ? value.onTabRequest : undefined;
  const onWebViewEvent =
    typeof value.onWebViewEvent === "function" ? value.onWebViewEvent : undefined;
  const dispose = typeof value.dispose === "function" ? value.dispose : undefined;
  const mcpServers = resolveActivatedMcpServers(value.mcpServers);
  const providers = resolveActivatedProviders(value.providers);
  const exportsMap = resolveActivatedExports(value.exports);
  const search = resolveActivatedSearch(value.search);
  if (
    !search &&
    !mcpServers &&
    !providers &&
    !exportsMap &&
    !actions &&
    !systemPrompt &&
    !getSystemPrompt &&
    !onEvent &&
    !onTabRequest &&
    !onPageRequest &&
    !onViewRequest &&
    !onOpenLink &&
    !onWebViewEvent &&
    !dispose
  ) {
    return undefined;
  }

  return Object.assign(
    {},
    actions ? { actions } : {},
    systemPrompt ? { systemPrompt } : {},
    getSystemPrompt ? { getSystemPrompt } : {},
    onEvent ? { onEvent: onEvent as HostActivatedExtension["onEvent"] } : {},
    onPageRequest
      ? { onPageRequest: onPageRequest as HostActivatedExtension["onPageRequest"] }
      : {},
    onViewRequest
      ? { onViewRequest: onViewRequest as HostActivatedExtension["onViewRequest"] }
      : {},
    onOpenLink ? { onOpenLink: onOpenLink as HostActivatedExtension["onOpenLink"] } : {},
    onTabRequest ? { onTabRequest: onTabRequest as HostActivatedExtension["onTabRequest"] } : {},
    onWebViewEvent
      ? { onWebViewEvent: onWebViewEvent as HostActivatedExtension["onWebViewEvent"] }
      : {},
    dispose ? { dispose: dispose as HostActivatedExtension["dispose"] } : {},
    mcpServers ? { mcpServers } : {},
    providers ? { providers } : {},
    exportsMap ? { exports: exportsMap } : {},
    search ? { search } : {},
  ) as HostActivatedExtension;
}

function resolveActivatedExports(value: unknown): HostActivatedExtension["exports"] {
  if (!isRecord(value)) {
    return undefined;
  }
  const entries = Object.entries(value).filter(([, exportedApi]) => exportedApi !== undefined);
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

function resolveActivatedSearch(value: unknown): HostActivatedExtension["search"] {
  if (!isRecord(value)) {
    return undefined;
  }
  const entries = Object.entries(value).filter(
    ([, provider]) => isRecord(provider) && typeof provider.run === "function",
  );
  return entries.length > 0
    ? (Object.fromEntries(entries) as HostActivatedExtension["search"])
    : undefined;
}

function resolveActivatedProviders(value: unknown): HostActivatedExtension["providers"] {
  if (!isRecord(value)) {
    return undefined;
  }
  const entries = Object.entries(value).filter(
    ([, implementation]) =>
      isRecord(implementation) && typeof implementation.createInstance === "function",
  );
  return entries.length > 0
    ? (Object.fromEntries(entries) as HostActivatedExtension["providers"])
    : undefined;
}

function resolveActivatedMcpServers(value: unknown): HostActivatedExtension["mcpServers"] {
  if (!isRecord(value)) {
    return undefined;
  }
  const entries = Object.entries(value).filter(([, factory]) => typeof factory === "function");
  return entries.length > 0
    ? (Object.fromEntries(entries) as HostActivatedExtension["mcpServers"])
    : undefined;
}

function resolveActivatedExtensionActions(
  value: unknown,
): HostActivatedExtension["actions"] | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const entries = Object.entries(value).filter(([, handler]) => typeof handler === "function");
  return entries.length > 0
    ? (Object.fromEntries(entries) as HostActivatedExtension["actions"])
    : undefined;
}

function resolveActivateHandler<THostApi>(
  loadedModule: unknown,
): ((context: HostExtensionActivationContext<THostApi>) => unknown) | undefined {
  if (typeof loadedModule === "function") {
    return loadedModule as (context: HostExtensionActivationContext<THostApi>) => unknown;
  }

  if (!isRecord(loadedModule)) {
    return undefined;
  }

  if (typeof loadedModule.activate === "function") {
    return loadedModule.activate as (context: HostExtensionActivationContext<THostApi>) => unknown;
  }

  const defaultExport = loadedModule.default;
  if (typeof defaultExport === "function") {
    return defaultExport as (context: HostExtensionActivationContext<THostApi>) => unknown;
  }

  if (isRecord(defaultExport) && typeof defaultExport.activate === "function") {
    return defaultExport.activate as (context: HostExtensionActivationContext<THostApi>) => unknown;
  }

  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
