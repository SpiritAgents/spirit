import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import type {
  AutomationTriggerMenuPage,
  AutomationTriggerPollOutput,
  AutomationTriggerValidation,
} from "@spiritagent/automations/trigger-provider";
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
import { assertHostExtensionJsonValue } from "./extension-tab-values.js";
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
  type HostExtensionApisAccessor,
  type HostExtensionConsumeDeclaration,
  type HostExtensionContributionPointsRegistry,
  type HostExtensionEvent,
  type HostExtensionManifest,
  type HostExtensionMcpServer,
  type HostExtensionProductInfo,
  type HostExtensionRuntimeInfo,
  type HostExtensionSecretsAccessor,
  type HostExtensionSettingsAccessor,
  type HostExtensionSystemPromptContribution,
  type HostInstalledExtension,
  type InvokeExtensionActionRequest,
  type InvokeExtensionAutomationTriggerMenuRequest,
  type InvokeExtensionAutomationTriggerPollRequest,
  type InvokeExtensionAutomationTriggerRequest,
  type InvokeExtensionTabRequest,
  type RunExtensionRequest,
  type ValidateExtensionAutomationTriggerRequest,
} from "./manifest/types.js";
import { createSecretsAccessor, createSettingsAccessor } from "./settings-secrets.js";
import type { ExtensionManagementContext, ExtensionStateStore } from "./storage.js";

const EXTENSION_PRODUCT_INFO: HostExtensionProductInfo = Object.freeze({
  name: product.name,
});

function resolveRuntimeLocale(localeSource: ExtensionManagementContext["locale"]): string {
  return resolveExtensionContextLocale(localeSource)?.trim() || "en-US";
}

const activationStackStorage = new AsyncLocalStorage<readonly string[]>();

class CircularExtensionDependencyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CircularExtensionDependencyError";
  }
}

export interface ResolvedConsumedExtensionApi {
  providerId: string;
  providerEntry: ActivatedExtensionCacheEntry;
  version: string;
  api: unknown;
}

export interface ActivatedExtensionCacheEntry {
  lifecycle: AbortController;
  activation?: Promise<void>;
  activationSettled: boolean;
  deactivating: boolean;
  deactivation?: Promise<void> | undefined;
  /** Provider IDs this entry is currently awaiting during activation (for concurrent cycle detection). */
  activatingDependencies: Set<string>;
  /** Active stack while this extension's activation is running; cleared once settled. */
  currentActivationStack?: readonly string[] | undefined;
  id: string;
  installedAtUnixMs: number;
  activationEvents: readonly HostExtensionActivationEventName[];
  runtimeInfo: HostExtensionRuntimeInfo;
  consumedApis: Map<string, ResolvedConsumedExtensionApi>;
  dependents: Set<string>;
  apis: HostExtensionApisAccessor;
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
  const target = await requireEnabledExtension(context, request.id);
  await ensureActivatedExtension(context, target, activatedExtensions, stateStore, {
    host: request.host,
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
    host: bindHostForExtension(request.host, target),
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
    host: bindHostForExtension(request.host, target),
    contributionPoints: createScopedContributionPointsRegistry(
      contributionPoints,
      entry.lifecycle.signal,
    ),
    apis: entry.apis,
    actionId: request.actionId,
    url: request.url,
    ...(request.sourceTabId ? { sourceTabId: request.sourceTabId } : {}),
    settings: createSettingsAccessor(target, stateStore),
    secrets: createSecretsAccessor(target, stateStore, entry.lifecycle.signal),
    log: (message) => request.logger?.log(`[extension:${target.id}] ${message}`),
  });
}

async function requireAutomationTriggerProvider<THostApi>(
  context: ExtensionManagementContext,
  activatedExtensions: Map<string, ActivatedExtensionCacheEntry>,
  stateStore: ExtensionStateStore,
  contributionPoints: HostExtensionContributionPointStore,
  request: InvokeExtensionAutomationTriggerRequest<THostApi>,
) {
  const target = await requireEnabledExtension(context, request.extensionId);
  const contribution = target.manifest.contributes?.automationTriggers?.find(
    (entry) => entry.id === request.contributionId,
  );
  if (!contribution) {
    throw new Error(
      `The extension does not declare the Automation trigger: ${request.contributionId}`,
    );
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
  const provider = entry.activatedExtension?.automationTriggers?.[request.contributionId];
  if (!provider) {
    throw new Error(
      `The extension does not export the Automation trigger provider: ${request.contributionId}`,
    );
  }
  return { target, entry, provider };
}

function automationTriggerBaseContext<THostApi>(
  target: HostInstalledExtension,
  entry: ActivatedExtensionCacheEntry,
  stateStore: ExtensionStateStore,
  request: InvokeExtensionAutomationTriggerRequest<THostApi>,
) {
  return {
    ...(request.locale ? { locale: request.locale } : {}),
    extension: entry.runtimeInfo,
    host: bindHostForExtension(request.host, target),
    contributionId: request.contributionId,
    settings: createSettingsAccessor(target, stateStore),
    secrets: createSecretsAccessor(target, stateStore, entry.lifecycle.signal),
  };
}

export async function validateExtensionAutomationTrigger<THostApi>(
  context: ExtensionManagementContext,
  activatedExtensions: Map<string, ActivatedExtensionCacheEntry>,
  stateStore: ExtensionStateStore,
  contributionPoints: HostExtensionContributionPointStore,
  request: ValidateExtensionAutomationTriggerRequest<THostApi>,
): Promise<AutomationTriggerValidation> {
  assertHostExtensionJsonValue(request.config, "Automation trigger config");
  if (Array.isArray(request.config)) {
    throw new Error("Automation trigger config must be an object.");
  }
  const { target, entry, provider } = await requireAutomationTriggerProvider(
    context,
    activatedExtensions,
    stateStore,
    contributionPoints,
    request,
  );
  const validation = await provider.validate({
    ...automationTriggerBaseContext(target, entry, stateStore, request),
    config: request.config,
  });
  if (!isRecord(validation) || typeof validation.label !== "string" || !validation.label.trim()) {
    throw new Error("Automation trigger validation must return a non-empty label.");
  }
  assertHostExtensionJsonValue(validation.config, "Validated Automation trigger config");
  if (Array.isArray(validation.config)) {
    throw new Error("Validated Automation trigger config must be an object.");
  }
  return { config: validation.config, label: validation.label.trim() };
}

export async function invokeExtensionAutomationTriggerMenu<THostApi>(
  context: ExtensionManagementContext,
  activatedExtensions: Map<string, ActivatedExtensionCacheEntry>,
  stateStore: ExtensionStateStore,
  contributionPoints: HostExtensionContributionPointStore,
  request: InvokeExtensionAutomationTriggerMenuRequest<THostApi>,
): Promise<AutomationTriggerMenuPage> {
  if (!Number.isInteger(request.page) || request.page < 1) {
    throw new Error("Automation trigger menu page must be a positive integer.");
  }
  if (request.path.some((entry) => !entry.trim())) {
    throw new Error("Automation trigger menu path ids must not be empty.");
  }
  const { target, entry, provider } = await requireAutomationTriggerProvider(
    context,
    activatedExtensions,
    stateStore,
    contributionPoints,
    request,
  );
  if (!provider.menu) {
    throw new Error(`The Automation trigger does not provide a menu: ${request.contributionId}`);
  }
  const page = await provider.menu({
    ...automationTriggerBaseContext(target, entry, stateStore, request),
    path: request.path,
    ...(request.query === undefined ? {} : { query: request.query }),
    page: request.page,
    signal: request.signal,
  });
  if (!isRecord(page) || !Array.isArray(page.items)) {
    throw new Error("Automation trigger menu must return an items array.");
  }
  return page;
}

export async function invokeExtensionAutomationTriggerPoll<THostApi>(
  context: ExtensionManagementContext,
  activatedExtensions: Map<string, ActivatedExtensionCacheEntry>,
  stateStore: ExtensionStateStore,
  contributionPoints: HostExtensionContributionPointStore,
  request: InvokeExtensionAutomationTriggerPollRequest<THostApi>,
): Promise<AutomationTriggerPollOutput> {
  for (const trigger of request.triggers) {
    if (!trigger.automationId.trim()) {
      throw new Error("Automation trigger poll targets require an automation id.");
    }
    assertHostExtensionJsonValue(trigger.config, "Automation trigger poll config");
    if (trigger.state !== undefined) {
      assertHostExtensionJsonValue(trigger.state, "Automation trigger poll state");
    }
  }
  const { target, entry, provider } = await requireAutomationTriggerProvider(
    context,
    activatedExtensions,
    stateStore,
    contributionPoints,
    request,
  );
  const output = await provider.poll({
    ...automationTriggerBaseContext(target, entry, stateStore, request),
    triggers: request.triggers,
    signal: request.signal,
  });
  if (!isRecord(output) || !Array.isArray(output.results)) {
    throw new Error("Automation trigger poll must return a results array.");
  }
  return output;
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
    host: bindHostForExtension(request.host, target),
    contributionPoints: createScopedContributionPointsRegistry(
      contributionPoints,
      entry.lifecycle.signal,
    ),
    apis: entry.apis,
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
  request: InvokeExtensionTabRequest<THostApi>,
  kind: "tab" | "view",
): Promise<unknown> {
  const target = await requireEnabledExtension(context, request.extensionId);
  const contribution = (
    kind === "tab" ? target.manifest.contributes?.ui?.tabs : target.manifest.contributes?.ui?.views
  )?.find((entry) => entry.id === request.contributionId);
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
      : entry.activatedExtension?.onViewRequest;
  if (!handler) {
    throw new Error(`The extension does not export a ${kind} request handler: ${target.id}`);
  }
  const signal = request.signal
    ? AbortSignal.any([request.signal, entry.lifecycle.signal])
    : entry.lifecycle.signal;
  signal.throwIfAborted();
  return handler({
    signal,
    extension: entry.runtimeInfo,
    product: EXTENSION_PRODUCT_INFO,
    get locale() {
      return resolveRuntimeLocale(context.locale);
    },
    host: bindHostForExtension(request.host, target),
    contributionPoints: createScopedContributionPointsRegistry(
      contributionPoints,
      entry.lifecycle.signal,
    ),
    apis: entry.apis,
    contributionId: request.contributionId,
    instanceId: request.instanceId,
    method: request.method,
    context: request.context,
    settings: createSettingsAccessor(target, stateStore),
    secrets: createSecretsAccessor(target, stateStore, signal),
    log: (message) => request.logger?.log(`[extension:${target.id}] ${message}`),
    ...(request.params === undefined ? {} : { params: request.params }),
  });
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

  for (const extension of installed) {
    if (!extension.enabled) {
      continue;
    }
    if (targetIds && !targetIds.has(extension.id)) {
      continue;
    }

    const mainEntry = extension.manifest.main;
    if (!mainEntry) {
      continue;
    }

    const activationEvents = extension.manifest.activationEvents ?? [];
    if (!activationEvents.includes(request.event.type)) {
      continue;
    }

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
  }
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
  const contributions: HostExtensionSystemPromptContribution[] = [];

  for (const extension of installed) {
    if (!extension.enabled) {
      continue;
    }
    if (!supportsSystemPromptContribution(extension.manifest) || !extension.manifest.main) {
      continue;
    }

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
        continue;
      }

      contributions.push({
        extensionId: extension.id,
        extensionName: extension.manifest.displayName,
        content,
      });
    } catch (error) {
      request.logger?.error(`[extension:${extension.id}] collect system prompt failed`, error);
    }
  }

  return contributions;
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
      detachConsumedApis(entry, activatedExtensions);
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

function detachConsumedApis(
  consumerEntry: ActivatedExtensionCacheEntry,
  activatedExtensions: Map<string, ActivatedExtensionCacheEntry>,
): void {
  for (const resolved of consumerEntry.consumedApis.values()) {
    resolved.providerEntry.dependents.delete(consumerEntry.id);
    const current = activatedExtensions.get(resolved.providerId);
    if (current === resolved.providerEntry) {
      current.dependents.delete(consumerEntry.id);
    }
  }
  consumerEntry.consumedApis.clear();
}

function bindConsumedApi(
  consumerEntry: ActivatedExtensionCacheEntry,
  apiId: string,
  providerEntry: ActivatedExtensionCacheEntry,
  version: string,
  api: unknown,
): void {
  if (consumerEntry.deactivating || consumerEntry.lifecycle.signal.aborted) {
    consumerEntry.lifecycle.signal.throwIfAborted();
    throw new Error(`Extension "${consumerEntry.id}" is being deactivated.`);
  }
  if (providerEntry.deactivating || providerEntry.lifecycle.signal.aborted) {
    providerEntry.lifecycle.signal.throwIfAborted();
    throw new Error(`Extension "${providerEntry.id}" is being deactivated.`);
  }
  const previous = consumerEntry.consumedApis.get(apiId);
  if (previous && previous.providerEntry !== providerEntry) {
    previous.providerEntry.dependents.delete(consumerEntry.id);
  }
  consumerEntry.consumedApis.set(apiId, {
    providerId: providerEntry.id,
    providerEntry,
    version,
    api,
  });
  providerEntry.dependents.add(consumerEntry.id);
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

async function resolveSingleConsumedApi<THostApi>(
  context: ExtensionManagementContext,
  consumerTarget: HostInstalledExtension,
  consumerEntry: ActivatedExtensionCacheEntry,
  apiId: string,
  consumeDecl: HostExtensionConsumeDeclaration,
  activatedExtensions: Map<string, ActivatedExtensionCacheEntry>,
  stateStore: ExtensionStateStore,
  options: {
    host: THostApi;
    contributionPoints: HostExtensionContributionPointStore;
    locale?: ExtensionManagementContext["locale"];
    logger?: Pick<Console, "error" | "log">;
  },
  activatingStack: readonly string[],
): Promise<unknown> {
  const installed = await listInstalledExtensions(context);
  const allProviders = installed.filter(
    (candidate) =>
      candidate.enabled &&
      !candidate.loadError &&
      candidate.id !== consumerTarget.id &&
      candidate.manifest.exports !== undefined &&
      Object.prototype.hasOwnProperty.call(candidate.manifest.exports, apiId),
  );

  const compatibleProviders = allProviders
    .filter((candidate) =>
      satisfiesSemverRange(candidate.manifest.exports![apiId]!.version, consumeDecl.range),
    )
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
    if (consumeDecl.optional) {
      return undefined;
    }
    if (allProviders.length === 0) {
      throw new Error(
        `Missing required extension API "${apiId}" (range "${consumeDecl.range}") for extension "${consumerTarget.id}".`,
      );
    }
    const available = allProviders
      .map((provider) => `${provider.id}@${provider.manifest.exports![apiId]!.version}`)
      .sort((left, right) => left.localeCompare(right, "en"))
      .join(", ");
    throw new Error(
      `Incompatible version for required extension API "${apiId}" (required "${consumeDecl.range}", available: ${available}) for extension "${consumerTarget.id}".`,
    );
  }

  const chosen = compatibleProviders[0]!;
  const chosenVersion = chosen.manifest.exports![apiId]!.version;
  consumerEntry.activatingDependencies.add(chosen.id);
  try {
    const providerEntry = await ensureActivatedExtension(
      context,
      chosen,
      activatedExtensions,
      stateStore,
      {
        host: options.host,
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
    const api = runtimeExports[apiId];
    bindConsumedApi(consumerEntry, apiId, providerEntry, chosenVersion, api);
    return api;
  } catch (error) {
    if (
      error instanceof CircularExtensionDependencyError ||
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
    consumerEntry.activatingDependencies.delete(chosen.id);
  }
}

function createApisAccessor<THostApi>(
  context: ExtensionManagementContext,
  target: HostInstalledExtension,
  entry: ActivatedExtensionCacheEntry,
  activatedExtensions: Map<string, ActivatedExtensionCacheEntry>,
  stateStore: ExtensionStateStore,
  options: {
    host: THostApi;
    contributionPoints: HostExtensionContributionPointStore;
    locale?: ExtensionManagementContext["locale"];
    logger?: Pick<Console, "error" | "log">;
  },
): HostExtensionApisAccessor {
  return {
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
    async resolve<T = unknown>(apiId: string): Promise<T | undefined> {
      const consumeDecl = assertDeclaredConsume(target, apiId);
      entry.lifecycle.signal.throwIfAborted();
      if (entry.deactivating) {
        throw new Error(`Extension "${target.id}" is being deactivated.`);
      }
      const existing = getLiveResolvedConsumedApi(entry, apiId, activatedExtensions);
      if (existing) {
        return existing.api as T;
      }
      const liveStack = activationStackStorage.getStore();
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
        options,
        stack,
      );
      return api as T | undefined;
    },
  };
}

type BindableExtensionHost = {
  boundExtensionId?: string;
  forExtension?: (extensionId: string) => unknown;
  workspaces?: unknown;
  sessions?: unknown;
};

function createCapabilityDeniedProxy(extensionId: string, capability: "workspaces" | "sessions") {
  const deny = (): never => {
    throw new Error(
      `Extension "${extensionId}" must declare the "${capability}" capability to use host.${capability}.`,
    );
  };
  if (capability === "workspaces") {
    return {
      list: async () => deny(),
      onChange: () => deny(),
    };
  }
  return {
    get: async () => deny(),
    moveWorkspace: async () => deny(),
  };
}

function bindHostForExtension<THostApi>(host: THostApi, target: HostInstalledExtension): THostApi {
  const candidate = host as BindableExtensionHost;
  const bound =
    candidate &&
    typeof candidate === "object" &&
    candidate.boundExtensionId !== target.id &&
    typeof candidate.forExtension === "function"
      ? (candidate.forExtension(target.id) as THostApi)
      : host;
  if (!bound || typeof bound !== "object") {
    return bound;
  }
  const capabilities = target.manifest.requestedCapabilities ?? [];
  const boundRecord = bound as Record<string, unknown>;
  const hasForExtension = "forExtension" in boundRecord;
  const gateWorkspaces =
    "workspaces" in boundRecord &&
    boundRecord.workspaces !== undefined &&
    !capabilities.includes("workspaces");
  const gateSessions =
    "sessions" in boundRecord &&
    boundRecord.sessions !== undefined &&
    !capabilities.includes("sessions");
  if (!hasForExtension && !gateWorkspaces && !gateSessions) {
    return bound;
  }
  const { forExtension: _forExtension, ...rest } = boundRecord;
  return {
    ...rest,
    ...(gateWorkspaces ? { workspaces: createCapabilityDeniedProxy(target.id, "workspaces") } : {}),
    ...(gateSessions ? { sessions: createCapabilityDeniedProxy(target.id, "sessions") } : {}),
  } as THostApi;
}

async function ensureActivatedExtension<THostApi>(
  context: ExtensionManagementContext,
  target: HostInstalledExtension,
  activatedExtensions: Map<string, ActivatedExtensionCacheEntry>,
  stateStore: ExtensionStateStore,
  options: {
    host: THostApi;
    contributionPoints: HostExtensionContributionPointStore;
    locale?: ExtensionManagementContext["locale"];
    logger?: Pick<Console, "error" | "log">;
    log: (message: string) => void;
    activationEvent?: HostExtensionEvent;
  },
  activatingStack: readonly string[] = [],
): Promise<ActivatedExtensionCacheEntry> {
  if (!options.contributionPoints.initialized) {
    options.contributionPoints.sync(await listInstalledExtensions(context));
  }
  const inheritedStack = activationStackStorage.getStore();
  const effectiveStack = activatingStack.length > 0 ? activatingStack : (inheritedStack ?? []);

  if (effectiveStack.includes(target.id)) {
    const cycleStart = effectiveStack.indexOf(target.id);
    const cyclePath = [...effectiveStack.slice(cycleStart), target.id].join(" -> ");
    throw new CircularExtensionDependencyError(
      `Circular extension dependency detected: ${cyclePath}`,
    );
  }

  while (true) {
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
      await cached.activation;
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
    dependents: new Set<string>(),
    apis: undefined as unknown as HostExtensionApisAccessor,
  };
  entry.apis = createApisAccessor(context, target, entry, activatedExtensions, stateStore, {
    host: options.host,
    contributionPoints: options.contributionPoints,
    locale: options.locale,
    ...(options.logger ? { logger: options.logger } : {}),
  });

  // Publish the lifetime before awaiting module activation so disable/remove can cancel it.
  activatedExtensions.set(target.id, entry);
  entry.activation = activationStackStorage.run(nextStack, async () => {
    if (target.manifest.consumes) {
      for (const [apiId, consumeDecl] of Object.entries(target.manifest.consumes)) {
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
            contributionPoints: options.contributionPoints,
            locale: options.locale,
            ...(options.logger ? { logger: options.logger } : {}),
          },
          nextStack,
        );
      }
    }

    entry.lifecycle.signal.throwIfAborted();
    const activated = await activateExtension(target, mainFilePath, {
      host: bindHostForExtension(options.host, target),
      contributionPoints: createScopedContributionPointsRegistry(
        options.contributionPoints,
        entry.lifecycle.signal,
      ),
      apis: entry.apis,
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
    return entry;
  } catch (error) {
    entry.activationSettled = true;
    entry.currentActivationStack = undefined;
    entry.activatingDependencies.clear();
    detachConsumedApis(entry, activatedExtensions);
    entry.lifecycle.abort();
    if (activatedExtensions.get(target.id) === entry) activatedExtensions.delete(target.id);
    throw error;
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
  const automationTriggers = resolveActivatedAutomationTriggers(value.automationTriggers);
  const systemPrompt =
    typeof value.systemPrompt === "string" && value.systemPrompt.trim()
      ? value.systemPrompt
      : undefined;
  const getSystemPrompt =
    typeof value.getSystemPrompt === "function"
      ? (value.getSystemPrompt as HostActivatedExtension["getSystemPrompt"])
      : undefined;
  const onEvent = typeof value.onEvent === "function" ? value.onEvent : undefined;
  const onViewRequest = typeof value.onViewRequest === "function" ? value.onViewRequest : undefined;
  const onOpenLink = typeof value.onOpenLink === "function" ? value.onOpenLink : undefined;
  const onTabRequest = typeof value.onTabRequest === "function" ? value.onTabRequest : undefined;
  const onWebViewEvent =
    typeof value.onWebViewEvent === "function" ? value.onWebViewEvent : undefined;
  const dispose = typeof value.dispose === "function" ? value.dispose : undefined;
  const mcpServers = resolveActivatedMcpServers(value.mcpServers);
  const providers = resolveActivatedProviders(value.providers);
  const exportsMap = resolveActivatedExports(value.exports);
  if (
    !mcpServers &&
    !providers &&
    !exportsMap &&
    !actions &&
    !automationTriggers &&
    !systemPrompt &&
    !getSystemPrompt &&
    !onEvent &&
    !onTabRequest &&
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
    automationTriggers ? { automationTriggers } : {},
    systemPrompt ? { systemPrompt } : {},
    getSystemPrompt ? { getSystemPrompt } : {},
    onEvent ? { onEvent: onEvent as HostActivatedExtension["onEvent"] } : {},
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
  ) as HostActivatedExtension;
}

function resolveActivatedExports(value: unknown): HostActivatedExtension["exports"] {
  if (!isRecord(value)) {
    return undefined;
  }
  const entries = Object.entries(value).filter(([, exportedApi]) => exportedApi !== undefined);
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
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

function resolveActivatedAutomationTriggers(
  value: unknown,
): HostActivatedExtension["automationTriggers"] | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const entries = Object.entries(value).filter(([, provider]) => {
    if (!isRecord(provider)) {
      return false;
    }
    return typeof provider.validate === "function" && typeof provider.poll === "function";
  });
  return entries.length > 0
    ? (Object.fromEntries(entries) as HostActivatedExtension["automationTriggers"])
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
