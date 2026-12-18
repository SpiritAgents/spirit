import { createHostAutomationStore } from "@spiritagent/automations";
import type {
  SpiritDesktopPageRequestContext,
  SpiritExtensionContext,
  SpiritExtensionMcpServerContext,
} from "@spiritagent/extension-sdk";

import { createAutomationMcpServer, createAutomationMcpTool } from "./mcp.js";
import type { AutomationPageMethods } from "./page-contract.js";
import { AutomationScheduler } from "./scheduler.js";
import { createTasks } from "./tasks.js";
import { createTriggerRegistry } from "./triggers/index.js";

type PageHandlers = {
  [K in keyof AutomationPageMethods]: (
    params: AutomationPageMethods[K]["params"],
    locale: string,
  ) => Promise<AutomationPageMethods[K]["result"]>;
};

export async function activate(context: SpiritExtensionContext) {
  const { host, signal } = context;
  const store = createHostAutomationStore(host.storage.getDataDirectory());
  const changed = () => {
    if (!signal.aborted) host.pages.emit("change");
  };
  const tool = createAutomationMcpTool();
  const triggers = createTriggerRegistry(context, (change) => {
    if (signal.aborted) return;
    changed();
    if (change === "providers") {
      tool.update(triggers.list());
      void scheduler.tick(true);
    }
  });
  const scheduler = new AutomationScheduler({
    store,
    triggers,
    context,
    changed,
    background: host.background,
    notify: (notification) => host.notifications.show(notification),
  });
  const tasks = createTasks(store, triggers, scheduler, signal, changed);
  const page: PageHandlers = {
    async snapshot() {
      const [automationsList, available] = await Promise.all([
        tasks.api.list(),
        triggers.listForPage(),
      ]);
      return { automationsList, triggers: available };
    },
    get: ({ id }) => tasks.api.get(id),
    async create(input) {
      await tasks.api.create(input);
    },
    async update({ id, patch }) {
      await tasks.api.update(id, patch);
    },
    delete: ({ id }) => tasks.api.delete(id),
    validate: (input, locale) => triggers.validate(input, locale),
    resolveMenu: (input, locale) => triggers.resolveMenu(input, locale),
    cancelMenu: (input) => triggers.cancelMenu(input),
  };

  await scheduler.initialize();
  return {
    exports: {
      "automation.triggers": triggers.api,
      "automation.tasks": tasks.api,
    },
    mcpServers: {
      automation: (client: SpiritExtensionMcpServerContext) =>
        createAutomationMcpServer(client, tasks, triggers, tool),
    },
    async onPageRequest(request: SpiritDesktopPageRequestContext) {
      request.signal.throwIfAborted();
      if (request.contributionId !== "automations" || !Object.hasOwn(page, request.method)) {
        throw new Error(`Unknown automation page method: ${request.method}`);
      }
      const handle = page[request.method as keyof PageHandlers];
      return handle(request.params as never, request.locale);
    },
    async dispose() {
      await scheduler.dispose();
    },
  };
}
