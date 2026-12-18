import assert from "node:assert/strict";
import { test, vi } from "vitest";
import type {
  AutomationTriggerProvider,
  AutomationTriggersApi,
} from "@spiritagent/extension-sdk/automation";
import type {
  SpiritContributionPointEntry,
  SpiritExtensionApiConsumer,
} from "@spiritagent/extension-sdk";

import { createTriggerRegistry } from "./index.js";
import { createAutomationMcpTool } from "../mcp.js";

const contributorId = "personal/activity";
const contributionId = "updates";
const kind = "extension:personal/activity/updates";
const declaration = {
  id: contributionId,
  displayName: "Updates",
  description: "Respond to updates.",
  icon: { type: "file", path: "icons/activity.svg", monochrome: true },
  configuration: "menu",
  inputSchema: { type: "object" },
  authorization: "account",
};
const menu = { kind, sessionId: "menu", page: 1, path: [] };
const entry = { extensionId: contributorId, extensionName: "Activity", value: declaration };

function fixture(initialEntries: SpiritContributionPointEntry[] = [entry]) {
  const owner = new AbortController();
  const contributor = new AbortController();
  let entries = initialEntries;
  let locale = "en-US";
  let changed!: () => void;
  let bind!: (consumer: SpiritExtensionApiConsumer) => unknown;
  const onChange = vi.fn();
  const log = vi.fn();
  const registry = createTriggerRegistry(
    {
      signal: owner.signal,
      get locale() {
        return locale;
      },
      log,
      apis: {
        scoped(create) {
          bind = create;
          return {};
        },
      },
      contributionPoints: {
        list<T>() {
          return entries as SpiritContributionPointEntry<T>[];
        },
        onDidChange<T>(
          _point: string,
          notify: (items: readonly SpiritContributionPointEntry<T>[]) => void,
        ) {
          changed = () => notify(entries as SpiritContributionPointEntry<T>[]);
          return () => {};
        },
        async resolveIcon(_point, extensionId, path) {
          if (extensionId !== contributorId || path !== declaration.icon.path) return undefined;
          return { type: "image", dataUrl: "data:image/svg+xml;base64,PA==", monochrome: true };
        },
      },
    },
    onChange,
  );
  const provider: AutomationTriggerProvider = {
    isAuthorized: () => false,
    validate: ({ config, locale }) => ({ config, label: locale }),
    menu: ({ page, query }) => ({
      items: [
        { id: "event", label: "Event", action: "select", config: { page, query: query ?? "" } },
      ],
      hasMore: false,
    }),
    poll: ({ triggers }) => ({
      results: triggers.map(({ automationId }) => ({ automationId, checkpoint: { cursor: 1 } })),
    }),
  };
  const connect = (extensionId: string, signal: AbortSignal) =>
    bind({ extensionId, signal }) as AutomationTriggersApi;
  return {
    owner,
    contributor,
    registry,
    provider,
    onChange,
    log,
    connect,
    api: connect(contributorId, contributor.signal),
    refresh(next: SpiritContributionPointEntry[], language = locale) {
      entries = next;
      locale = language;
      changed();
    },
  };
}

test("only the declaring extension may register a trigger and page metadata follows locale and authorization changes", async () => {
  const { api, connect, provider, registry, refresh, onChange } = fixture();
  const other = connect("personal/other", new AbortController().signal);
  assert.throws(() => other.register(contributionId, provider), /Undeclared/);
  const release = api.register(contributionId, provider);
  assert.equal(registry.list()[0]?.kind, kind);
  assert.throws(() => api.register(contributionId, provider), /already registered/);
  assert.throws(() => other.update(contributionId, { name: "Other" }), /Unknown/);
  const [item] = await registry.listForPage();
  assert.equal(item?.icon.type, "image");
  assert.equal(item?.authorization?.configured, false);
  refresh(
    [
      {
        extensionId: contributorId,
        extensionName: "Activity",
        value: { ...declaration, displayName: "Ereignisse" },
      },
    ],
    "de",
  );
  assert.equal(registry.list()[0]?.name, "Ereignisse");
  assert.deepEqual(await registry.validate({ kind, config: {} }), {
    kind,
    config: {},
    label: "de",
  });
  const { items } = await registry.resolveMenu({ ...menu, query: "changes", page: 2 });
  assert.deepEqual(items[0], {
    id: "event",
    label: "Event",
    action: "select",
    config: { page: 2, query: "changes" },
  });
  provider.isAuthorized = () => true;
  onChange.mockClear();
  api.update(contributionId, { name: "Events" });
  assert.deepEqual(onChange.mock.calls, [["page"]]);
  const [updated] = await registry.listForPage();
  assert.equal(updated?.name, "Events");
  assert.equal(updated?.authorization?.configured, true);
  release();
  release();
  assert.deepEqual(registry.list(), []);
});

test("authorization updates from inside poll refresh the page without scheduling another poll", async () => {
  const { registry, api, provider, onChange, refresh } = fixture();
  provider.poll = () => {
    api.update(contributionId);
    return { results: [] };
  };
  const release = api.register(contributionId, provider);
  await registry.poll({
    extensionId: contributorId,
    contributionId,
    triggers: [],
    signal: new AbortController().signal,
  });
  refresh([{ ...entry, value: { ...declaration, displayName: "Events" } }]);
  refresh([
    { ...entry, value: { ...declaration, inputSchema: { type: "object", required: ["source"] } } },
  ]);
  release();
  assert.deepEqual(onChange.mock.calls.flat(), [
    "providers",
    "page",
    "page",
    "providers",
    "providers",
  ]);
});

test("bad nested schemas are isolated at startup and during live contribution changes", async () => {
  const invalid = { type: "object", properties: { key: { type: "strnig" } } };
  const bad = { ...entry, value: { ...declaration, id: "bad", inputSchema: invalid } };
  const { registry, api, provider, refresh, onChange, log } = fixture([bad, entry]);
  const tool = createAutomationMcpTool();
  onChange.mockImplementation((change) => {
    if (change === "providers") tool.update(registry.list());
  });
  assert.match(String(log.mock.calls[0]?.[0]), /bad/);
  assert.throws(() => api.register("bad", provider), /Undeclared/);
  api.register(contributionId, provider);
  const other = { ...entry, value: { ...declaration, id: "other" } };
  refresh([other, entry]);
  api.register("other", provider);
  const previous = registry.registrationGeneration(kind);
  refresh([other, { ...entry, value: { ...declaration, inputSchema: invalid } }]);
  assert.equal(log.mock.calls.length, 2);
  assert.deepEqual(
    registry.list().map((item) => item.contributionId),
    ["other"],
  );
  const check = (trigger: unknown) =>
    tool.inputSchema["~standard"].validate({ overview: "Review", trigger });
  assert.ok((await check({ kind, config: {} })).issues);
  assert.ok(!(await check({ kind: "time", schedule: { kind: "hourly" } })).issues);
  assert.ok(!(await check({ kind: "extension:personal/activity/other", config: {} })).issues);
  refresh([entry, other]);
  api.register(contributionId, provider);
  assert.notEqual(previous, registry.registrationGeneration(kind));
  assert.ok(!(await check({ kind, config: {} })).issues);
});

test("invalid declarations are isolated and providers cannot return non-JSON state or mutate another target", async () => {
  const { api, provider, registry, refresh, log } = fixture();
  refresh([
    {
      extensionId: contributorId,
      extensionName: "Activity",
      value: {
        ...declaration,
        id: "bad",
        inputSchema: { type: "object", properties: { item: { $ref: "#" } } },
      },
    },
    { extensionId: contributorId, extensionName: "Activity", value: declaration },
  ]);
  assert.equal(log.mock.calls.length, 1);
  assert.throws(() => api.register("bad", provider), /Undeclared/);
  api.register(contributionId, provider);
  const cycle: unknown[] = [];
  cycle.push(cycle);
  for (const value of [Infinity, new Date(0), cycle]) {
    provider.validate = () => ({ label: "Invalid", config: { value: value as never } });
    await assert.rejects(registry.validate({ kind, config: {} }), /validated config/);
  }
  const request = {
    extensionId: contributorId,
    contributionId,
    triggers: [{ automationId: "job", config: { count: 2 } }],
    signal: new AbortController().signal,
  };
  assert.deepEqual(await registry.poll(request), {
    results: [{ automationId: "job", checkpoint: { cursor: 1 } }],
  });
  provider.poll = ({ triggers }) => {
    triggers[0]!.config.count = 4;
    return { results: [{ automationId: "different", checkpoint: { cursor: 2 } }] };
  };
  await assert.rejects(registry.poll(request), /Unexpected/);
  assert.equal(request.triggers[0]?.config.count, 2);
});

test("event ids must be unique per automation, even when a poll batches subscriptions", async () => {
  const { api, provider, registry } = fixture();
  const event = { id: "change", summary: "New change", checkpoint: { cursor: 2 } };
  const events = [event];
  provider.poll = ({ triggers }) => ({
    results: triggers.map(({ automationId }) => ({ automationId, events })),
  });
  api.register(contributionId, provider);
  const request = {
    extensionId: contributorId,
    contributionId,
    triggers: ["a", "b"].map((automationId) => ({
      automationId,
      config: {},
      state: { cursor: 1 },
    })),
    signal: new AbortController().signal,
  };
  const { results } = await registry.poll(request);
  assert.deepEqual(
    results.map((result) => result.events?.[0]?.id),
    ["change", "change"],
  );
  events.push({ ...event, id: " change " });
  await assert.rejects(registry.poll(request), /Duplicate trigger event id/);
});

test("superseded and cancelled menus stop waiting even for an unresponsive provider", async () => {
  const { api, provider, registry } = fixture();
  const signals: AbortSignal[] = [];
  provider.menu = ({ signal }) => {
    signals.push(signal);
    return new Promise(() => {});
  };
  api.register(contributionId, provider);
  const first = registry.resolveMenu(menu);
  await Promise.resolve();
  const next = registry.resolveMenu({ ...menu, query: "q" });
  await assert.rejects(first, { name: "AbortError" });
  assert.equal(signals[0]?.aborted, true);
  assert.equal(signals[1]?.aborted, false);
  await registry.cancelMenu({ sessionId: menu.sessionId });
  await assert.rejects(next, { name: "AbortError" });
  assert.equal(signals[1]?.aborted, true);
});

test.each(["contributor", "owner", "scheduler"] as const)(
  "%s cancellation invalidates a pending poll",
  async (source) => {
    const f = fixture();
    const scheduler = new AbortController();
    let observed!: AbortSignal;
    f.provider.poll = ({ signal }) => {
      observed = signal;
      return new Promise(() => {});
    };
    f.api.register(contributionId, f.provider);
    const pending = f.registry.poll({
      extensionId: contributorId,
      contributionId,
      signal: scheduler.signal,
      triggers: [{ automationId: "job", config: {} }],
    });
    await Promise.resolve();
    const controller = source === "scheduler" ? scheduler : f[source];
    controller.abort();
    await assert.rejects(pending, { name: "AbortError" });
    assert.equal(observed.aborted, true);
    if (source !== "scheduler") {
      assert.deepEqual(f.registry.list(), []);
      assert.throws(() => f.api.register(contributionId, f.provider), { name: "AbortError" });
    }
  },
);
