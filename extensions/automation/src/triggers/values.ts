import type {
  AutomationTriggerIcon,
  AutomationTriggerMenuItem,
  AutomationTriggerMenuPage,
  AutomationTriggerPollOutput,
  AutomationTriggerPollTarget,
  AutomationTriggerProviderEvent,
  RegisteredAutomationTriggerContribution,
} from "@spiritagent/extension-sdk/automation";
import type { SpiritContributionPointEntry } from "@spiritagent/extension-sdk";
import { isSpiritIconName } from "@spiritagent/icons/names";

type JsonObject = AutomationTriggerPollTarget["config"];

export function nonempty(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`Invalid trigger ${field}.`);
  return value.trim();
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// Exports run in the same process. A provider must not retain a mutable reference
// to a saved definition or return values which silently change during persistence.
export function jsonObject(value: unknown, field: string): JsonObject {
  if (!record(value)) throw new Error(`Invalid trigger ${field}.`);
  const ancestors = new Set<object>();
  const copy = (item: unknown): JsonObject[string] => {
    if (
      item === null ||
      typeof item === "string" ||
      typeof item === "boolean" ||
      (typeof item === "number" && Number.isFinite(item))
    ) {
      return item;
    }
    if (typeof item !== "object" || ancestors.has(item))
      throw new Error(`Invalid trigger ${field}.`);
    ancestors.add(item);
    try {
      if (Array.isArray(item)) return Array.from(item, copy);
      const proto = Object.getPrototypeOf(item);
      if (proto !== Object.prototype && proto !== null)
        throw new Error(`Invalid trigger ${field}.`);
      return Object.fromEntries(Object.entries(item).map(([key, child]) => [key, copy(child)]));
    } finally {
      ancestors.delete(item);
    }
  };
  return copy(value) as JsonObject;
}

export function triggerIcon(value: unknown): AutomationTriggerIcon {
  if (record(value)) {
    if (value.type === "spirit" && typeof value.name === "string" && isSpiritIconName(value.name)) {
      return { type: "spirit", name: value.name };
    }
    const options = value.monochrome === true ? { monochrome: true } : {};
    if (value.type === "file") {
      return { type: "file", path: nonempty(value.path, "icon path"), ...options };
    }
    if (
      value.type === "image" &&
      typeof value.dataUrl === "string" &&
      /^data:image\/(?:png|jpeg|webp|svg\+xml);base64,[a-zA-Z0-9+/]+={0,2}$/u.test(value.dataUrl) &&
      Buffer.byteLength(value.dataUrl.slice(value.dataUrl.indexOf(",") + 1), "base64") <= 64 * 1024
    ) {
      return { type: "image", dataUrl: value.dataUrl, ...options };
    }
  }
  throw new Error("Invalid trigger icon.");
}

function hasSchemaReference(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasSchemaReference);
  return (
    record(value) &&
    (Object.hasOwn(value, "$ref") ||
      Object.hasOwn(value, "$dynamicRef") ||
      Object.values(value).some(hasSchemaReference))
  );
}

export function triggerKind(extensionId: string, contributionId: string): `extension:${string}` {
  return `extension:${extensionId}/${contributionId}`;
}

export function parseContribution({
  extensionId,
  value,
}: SpiritContributionPointEntry): RegisteredAutomationTriggerContribution {
  if (!record(value)) throw new Error("An automation trigger must be an object.");
  const id = nonempty(value.id, "id");
  if (!/^[a-z0-9]+(?:[._-][a-z0-9]+)*$/u.test(id)) throw new Error("Invalid trigger id.");
  if (value.configuration !== undefined && value.configuration !== "menu") {
    throw new Error("Invalid trigger configuration.");
  }
  const inputSchema = jsonObject(value.inputSchema, "schema");
  if (inputSchema.type !== "object" || hasSchemaReference(inputSchema)) {
    throw new Error("A trigger requires a self-contained object schema.");
  }
  return {
    id,
    kind: triggerKind(extensionId, id),
    extensionId,
    contributionId: id,
    name: nonempty(value.displayName, "display name"),
    description: nonempty(value.description, "description"),
    inputSchema,
    icon: triggerIcon(value.icon),
    ...(value.configuration === "menu" ? { configuration: "menu" } : {}),
    ...(value.authorization !== undefined
      ? { authorization: nonempty(value.authorization, "authorization") }
      : {}),
  };
}

export function parseMenu(page: AutomationTriggerMenuPage): AutomationTriggerMenuPage {
  if (!Array.isArray(page?.items)) throw new Error("A trigger menu must contain an items array.");
  const items = page.items.map((item): AutomationTriggerMenuItem => {
    if (item?.action !== "submenu" && item?.action !== "select")
      throw new Error("Invalid trigger menu action.");
    const common = {
      id: nonempty(item.id, "menu item id"),
      label: nonempty(item.label, "menu item label"),
      ...(typeof item.description === "string" ? { description: item.description } : {}),
      ...(item.disabled === true ? { disabled: true } : {}),
      ...(item.icon ? { icon: triggerIcon(item.icon) } : {}),
    };
    return item.action === "select"
      ? { ...common, action: "select", config: jsonObject(item.config, "menu selection") }
      : { ...common, action: "submenu" };
  });
  return {
    items,
    ...(typeof page.searchPlaceholder === "string"
      ? { searchPlaceholder: page.searchPlaceholder }
      : {}),
    ...(typeof page.hasMore === "boolean" ? { hasMore: page.hasMore } : {}),
  };
}

function parseEvents(events: AutomationTriggerProviderEvent[]): AutomationTriggerProviderEvent[] {
  if (!Array.isArray(events)) throw new Error("A trigger poll must contain an events array.");
  const ids = new Set<string>();
  return events.map((event) => {
    const id = nonempty(event.id, "event id");
    if (ids.has(id)) throw new Error("Duplicate trigger event id.");
    ids.add(id);
    return {
      id,
      summary: nonempty(event.summary, "event summary"),
      checkpoint: jsonObject(event.checkpoint, "event checkpoint"),
      ...(event.context !== undefined
        ? { context: jsonObject(event.context, "event context") }
        : {}),
    };
  });
}

export function parsePoll(
  output: AutomationTriggerPollOutput,
  targets: AutomationTriggerPollTarget[],
): AutomationTriggerPollOutput {
  if (!Array.isArray(output?.results))
    throw new Error("A trigger poll must contain a results array.");
  const expected = new Set(targets.map((item) => item.automationId));
  return {
    results: output.results.map((result) => {
      if (!expected.delete(result?.automationId))
        throw new Error("Unexpected trigger poll result.");
      if (result.error !== undefined) {
        return { automationId: result.automationId, error: nonempty(result.error, "poll error") };
      }
      return {
        automationId: result.automationId,
        ...(result.checkpoint !== undefined
          ? { checkpoint: jsonObject(result.checkpoint, "checkpoint") }
          : {}),
        ...(result.events !== undefined ? { events: parseEvents(result.events) } : {}),
      };
    }),
  };
}
