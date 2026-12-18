import {
  normalizeAutomationTrigger,
  type AutomationTasksApi,
  type AutomationTriggerInput,
  type ValidatedAutomationCreateInput,
  type HostAutomationStore,
  type AutomationTrigger,
  type ValidatedAutomationUpdateInput,
} from "@spiritagent/automations";

import type { AutomationScheduler } from "./scheduler.js";
import type { TriggerRegistry } from "./triggers/index.js";

export function createTasks(
  store: HostAutomationStore,
  triggers: Pick<TriggerRegistry, "validate">,
  scheduler: Pick<AutomationScheduler, "refresh" | "run" | "cancel" | "initializeTrigger">,
  signal: AbortSignal,
  changed: () => void,
) {
  async function validate(
    input: AutomationTriggerInput,
    locale?: string,
  ): Promise<AutomationTrigger> {
    signal.throwIfAborted();
    if (input?.kind === "time") {
      const parsed = normalizeAutomationTrigger(input);
      if (parsed) return parsed;
    } else if (input?.kind) {
      return triggers.validate({ kind: input.kind, config: input.config }, locale);
    }
    throw new Error("Invalid automation trigger.");
  }

  async function afterMutation() {
    await scheduler.refresh();
    changed();
  }

  async function save(input: ValidatedAutomationCreateInput) {
    signal.throwIfAborted();
    const result = await store.create(input);
    await afterMutation();
    return scheduler.initializeTrigger(result);
  }

  async function resolve(selector: string) {
    signal.throwIfAborted();
    const key = selector.trim();
    if (!key) throw new Error("An automation ID or title is required.");
    const list = await store.listSummaries();
    const exact = list.find((item) => item.id === key);
    const matches = exact
      ? [exact]
      : list.filter(
          (item) => item.id.startsWith(key) || item.title.toLowerCase() === key.toLowerCase(),
        );
    if (matches.length > 1) {
      throw new Error(`Multiple automations match "${key}". Specify the full automation ID.`);
    }
    if (!matches[0]) throw new Error(`Automation not found: ${key}`);
    return matches[0].id;
  }

  const api: AutomationTasksApi = {
    async list() {
      signal.throwIfAborted();
      return store.listSummaries();
    },
    async get(id) {
      signal.throwIfAborted();
      return store.get(id);
    },
    async create(input) {
      return save({ ...input, trigger: await validate(input.trigger) });
    },
    async update(id, patch) {
      const { trigger, ...fields } = patch;
      const updated: ValidatedAutomationUpdateInput = { ...fields };
      if (trigger !== undefined) updated.trigger = await validate(trigger);
      signal.throwIfAborted();
      const result = await store.update(id, updated);
      await afterMutation();
      return trigger !== undefined || patch.enabled ? scheduler.initializeTrigger(result) : result;
    },
    async delete(id) {
      signal.throwIfAborted();
      await store.delete(id);
      scheduler.cancel(id);
      await afterMutation();
    },
    async toggle(selector, enabled) {
      const id = await resolve(selector);
      signal.throwIfAborted();
      const updated = await store.toggle(id, enabled);
      await afterMutation();
      await scheduler.initializeTrigger(updated);
      return { id: updated.id, title: updated.title, enabled: updated.enabled };
    },
    async run(selector) {
      const record = await api.get(await resolve(selector));
      if (!record) throw new Error(`Automation not found: ${selector}`);
      return scheduler.run(record.definition);
    },
  };
  return { api, validate, save };
}

export type AutomationTasks = ReturnType<typeof createTasks>;
