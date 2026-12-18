import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { AutomationExtensionTrigger } from "@spiritagent/automations";
import type {
  AutomationTriggerIcon,
  AutomationTriggerMenuPage,
  AutomationTriggerPollOutput,
  AutomationTriggerPollTarget,
  AutomationTriggerProvider,
  AutomationTriggersApi,
  RegisteredAutomationTriggerContribution,
} from "@spiritagent/extension-sdk/automation";
import type { SpiritExtensionContext } from "@spiritagent/extension-sdk";

import { compileAutomationSchema, createAutomationContributedTool } from "../create-automation.js";
import type {
  CancelTriggerMenuRequest,
  ContributedTrigger,
  ResolveTriggerMenuRequest,
  ValidateTriggerRequest,
} from "../page-contract.js";
import {
  jsonObject,
  nonempty,
  parseContribution,
  parseMenu,
  parsePoll,
  triggerIcon,
  triggerKind,
} from "./values.js";

const POINT = "automation.triggers";
const REQUEST_TIMEOUT_MS = 45_000;
const AUTHORIZATION_TIMEOUT_MS = 5_000;

interface Registration {
  provider: AutomationTriggerProvider;
  generation: string;
  signal: AbortSignal;
  dispose(): void;
  overrides: { name?: string; icon?: AutomationTriggerIcon };
}

function supportsDefinition(
  provider: AutomationTriggerProvider,
  definition: RegisteredAutomationTriggerContribution,
) {
  return (
    typeof provider?.validate === "function" &&
    typeof provider.poll === "function" &&
    (definition.configuration !== "menu" || typeof provider.menu === "function") &&
    (!definition.authorization || typeof provider.isAuthorized === "function")
  );
}

interface PollRequest {
  extensionId: string;
  contributionId: string;
  triggers: AutomationTriggerPollTarget[];
  signal: AbortSignal;
}

// Third-party callbacks can ignore their signal. Stop waiting immediately on
// cancellation and never accept the stale result after a provider is replaced.
async function runWithSignal<T>(signal: AbortSignal, run: () => T | Promise<T>): Promise<T> {
  signal.throwIfAborted();
  const aborted = Promise.withResolvers<never>();
  const onAbort = () => aborted.reject(signal.reason);
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    const result = await Promise.race([
      Promise.resolve().then(() => {
        signal.throwIfAborted();
        return run();
      }),
      aborted.promise,
    ]);
    signal.throwIfAborted();
    return result;
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

interface TriggerContext extends Pick<SpiritExtensionContext, "signal" | "locale" | "log"> {
  apis: Pick<SpiritExtensionContext["apis"], "scoped">;
  contributionPoints: Pick<
    SpiritExtensionContext["contributionPoints"],
    "list" | "onDidChange" | "resolveIcon"
  >;
}

export function createTriggerRegistry(
  context: TriggerContext,
  onChange: (change: "providers" | "page") => void,
) {
  const registrations = new Map<string, Registration>();
  const menus = new Map<string, { kind: string; controller: AbortController }>();
  let definitions = new Map<string, RegisteredAutomationTriggerContribution>();

  function syncDefinitions() {
    const next = new Map<string, RegisteredAutomationTriggerContribution>();
    let schemasChanged = false;
    const entries = context.contributionPoints.list(POINT);
    for (const entry of entries) {
      try {
        const definition = parseContribution(entry);
        if (next.has(definition.kind)) throw new Error("Duplicate trigger id.");
        schemasChanged ||= !isDeepStrictEqual(
          definitions.get(definition.kind)?.inputSchema,
          definition.inputSchema,
        );
        next.set(definition.kind, definition);
      } catch (error) {
        context.log(`Ignoring a trigger from ${entry.extensionId}: ${String(error)}`);
      }
    }
    if (schemasChanged) {
      // Compile in the tool's actual oneOf context, including conflicts between
      // contributions. Only a failed batch needs individual isolation.
      const check = (items: RegisteredAutomationTriggerContribution[]) =>
        compileAutomationSchema(createAutomationContributedTool(items).inputSchema);
      try {
        check([...next.values()]);
      } catch {
        const valid: RegisteredAutomationTriggerContribution[] = [];
        for (const definition of next.values()) {
          try {
            check([...valid, definition]);
            valid.push(definition);
          } catch (error) {
            next.delete(definition.kind);
            context.log(`Ignoring trigger ${definition.kind}: ${String(error)}`);
          }
        }
      }
    }
    let providersChanged = false;
    for (const [kind, registration] of registrations) {
      const previous = definitions.get(kind)!;
      const definition = next.get(kind);
      if (!definition || !supportsDefinition(registration.provider, definition)) {
        registrations.delete(kind);
        registration.dispose();
        providersChanged = true;
      } else if (
        previous.configuration !== definition.configuration ||
        previous.authorization !== definition.authorization ||
        !isDeepStrictEqual(previous.inputSchema, definition.inputSchema)
      ) {
        registration.generation = randomUUID();
        providersChanged = true;
      }
    }
    definitions = next;
    return providersChanged;
  }

  syncDefinitions();
  context.contributionPoints.onDidChange(POINT, () => {
    onChange(syncDefinitions() ? "providers" : "page");
  });

  function current(kind: string) {
    context.signal.throwIfAborted();
    const definition = definitions.get(kind);
    const registration = registrations.get(kind);
    if (!definition || !registration)
      throw new Error(`Unknown Automation trigger contribution: ${kind}`);
    registration.signal.throwIfAborted();
    return { definition, registration };
  }

  const api = context.apis.scoped<AutomationTriggersApi>(({ extensionId, signal }) => ({
    register(contributionId, provider) {
      signal.throwIfAborted();
      context.signal.throwIfAborted();
      const kind = triggerKind(extensionId, contributionId);
      const definition = definitions.get(kind);
      if (!definition) throw new Error(`Undeclared Automation trigger: ${kind}`);
      if (registrations.has(kind))
        throw new Error(`Automation trigger already registered: ${kind}`);
      if (!supportsDefinition(provider, definition)) {
        throw new Error(`Incomplete Automation trigger provider: ${kind}`);
      }
      const controller = new AbortController();
      const lifetime = AbortSignal.any([context.signal, signal, controller.signal]);
      const dispose = () => controller.abort();
      registrations.set(kind, {
        provider,
        generation: randomUUID(),
        signal: lifetime,
        dispose,
        overrides: {},
      });
      lifetime.addEventListener(
        "abort",
        () => {
          if (registrations.delete(kind) && !context.signal.aborted) onChange("providers");
        },
        { once: true },
      );
      onChange("providers");
      return dispose;
    },
    update(contributionId, patch) {
      signal.throwIfAborted();
      const { registration } = current(triggerKind(extensionId, contributionId));
      registration.overrides = {
        ...registration.overrides,
        ...(patch?.name !== undefined ? { name: nonempty(patch.name, "name") } : {}),
        ...(patch?.icon !== undefined ? { icon: triggerIcon(patch.icon) } : {}),
      };
      onChange("page");
    },
  }));

  function list(): RegisteredAutomationTriggerContribution[] {
    const result: RegisteredAutomationTriggerContribution[] = [];
    for (const definition of definitions.values()) {
      const registration = registrations.get(definition.kind);
      if (registration) result.push({ ...definition, ...registration.overrides });
    }
    return result;
  }

  async function pageIcon(
    extensionId: string,
    icon: AutomationTriggerIcon,
  ): Promise<AutomationTriggerIcon> {
    if (icon.type !== "file") return icon;
    return (
      (await context.contributionPoints.resolveIcon(POINT, extensionId, icon.path)) ?? {
        type: "spirit",
        name: "clock",
      }
    );
  }

  async function listForPage(): Promise<ContributedTrigger[]> {
    const items = await Promise.all(
      list().map(async (entry) => {
        const registration = registrations.get(entry.kind)!;
        const {
          authorization,
          extensionId,
          contributionId,
          kind,
          name,
          description,
          configuration,
          inputSchema,
        } = entry;
        const configured = authorization
          ? await runWithSignal(
              AbortSignal.any([registration.signal, AbortSignal.timeout(AUTHORIZATION_TIMEOUT_MS)]),
              () => registration.provider.isAuthorized!(authorization),
            ).catch(() => false)
          : undefined;
        const icon = await pageIcon(extensionId, entry.icon);
        if (registration.signal.aborted) return undefined;
        return {
          kind,
          extensionId,
          contributionId,
          name,
          description,
          inputSchema,
          configuration: configuration ?? "none",
          icon,
          ...(authorization ? { authorization: { configured: configured === true } } : {}),
        } satisfies ContributedTrigger;
      }),
    );
    return items.filter((item): item is ContributedTrigger => item !== undefined);
  }

  async function validate(
    request: ValidateTriggerRequest,
    locale = context.locale,
  ): Promise<AutomationExtensionTrigger> {
    const { definition, registration } = current(request.kind);
    const signal = AbortSignal.any([registration.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]);
    const config = jsonObject(request.config, "config");
    const { contributionId, extensionId } = definition;
    const result = await runWithSignal(signal, () =>
      registration.provider.validate({ contributionId, config, signal, locale }),
    );
    return {
      kind: triggerKind(extensionId, contributionId),
      label: nonempty(result?.label, "label"),
      config: jsonObject(result.config, "validated config"),
    };
  }

  async function resolveMenu(
    request: ResolveTriggerMenuRequest,
    locale = context.locale,
  ): Promise<AutomationTriggerMenuPage> {
    const sessionId = nonempty(request.sessionId, "menu session id");
    const { kind, path, query, page } = request;
    if (
      !Array.isArray(path) ||
      path.some((id) => typeof id !== "string" || !id.trim()) ||
      (query !== undefined && typeof query !== "string") ||
      !Number.isSafeInteger(page) ||
      page < 1
    ) {
      throw new Error("Invalid Automation trigger menu request.");
    }
    const { definition, registration } = current(kind);
    if (definition.configuration !== "menu") throw new Error(`Trigger has no menu: ${kind}`);
    const pending = menus.get(sessionId);
    if (pending && pending.kind !== kind)
      throw new Error("Trigger menu session provider cannot change.");
    pending?.controller.abort();
    const controller = new AbortController();
    menus.set(sessionId, { kind, controller });
    const signal = AbortSignal.any([
      controller.signal,
      registration.signal,
      AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    ]);
    try {
      const result = await runWithSignal(signal, () =>
        registration.provider.menu!({
          contributionId: definition.contributionId,
          path: [...path],
          query,
          page,
          signal,
          locale,
        }),
      );
      const menu = parseMenu(result);
      await Promise.all(
        menu.items.map(async (item) => {
          if (item.icon) item.icon = await pageIcon(definition.extensionId, item.icon);
        }),
      );
      signal.throwIfAborted();
      return menu;
    } finally {
      if (menus.get(sessionId)?.controller === controller) menus.delete(sessionId);
    }
  }

  async function cancelMenu(request: CancelTriggerMenuRequest): Promise<void> {
    menus.get(nonempty(request.sessionId, "menu session id"))?.controller.abort();
  }

  async function poll(request: PollRequest): Promise<AutomationTriggerPollOutput> {
    const { extensionId, contributionId } = request;
    const { registration } = current(triggerKind(extensionId, contributionId));
    const signal = AbortSignal.any([registration.signal, request.signal]);
    const triggers = request.triggers.map((target) => ({
      automationId: nonempty(target.automationId, "poll target"),
      config: jsonObject(target.config, "poll config"),
      ...(target.state !== undefined ? { state: jsonObject(target.state, "poll state") } : {}),
    }));
    const output = await runWithSignal(signal, () =>
      registration.provider.poll({
        triggers,
        contributionId,
        signal,
        locale: context.locale,
      }),
    );
    return parsePoll(output, request.triggers);
  }

  // A batch may still be executing after poll() resolves. Its remaining events belong
  // to this registration, even when a replacement advertises the same kind.
  function registrationSignal(kind: string) {
    return registrations.get(kind)?.signal;
  }

  function registrationGeneration(kind: string) {
    return current(kind).registration.generation;
  }

  return {
    api,
    list,
    listForPage,
    validate,
    resolveMenu,
    cancelMenu,
    poll,
    registrationSignal,
    registrationGeneration,
  };
}

export type TriggerRegistry = ReturnType<typeof createTriggerRegistry>;
