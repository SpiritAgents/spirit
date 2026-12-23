import type {
  SpiritSearchGroup,
  SpiritSearchItem,
  SpiritSearchResult,
} from "@spiritagent/extension-sdk";

import { parseHostExtensionTabRuntimeIcon } from "./extension-tab-values.js";

/** Copies only the fields the quick picker knows, so a malformed result fails here. */
export function parseExtensionSearchResult(value: unknown): SpiritSearchResult {
  const result = record(value, "Search result");
  const ids = new Set<string>();
  const groups = list(result.groups, "Search result groups").map((entry): SpiritSearchGroup => {
    const group = record(entry, "Search group");
    return {
      ...optional(group, "name", string),
      items: list(group.items, "Search group items").map((item) => {
        const parsed = parseItem(item);
        if (ids.has(parsed.id)) throw new Error(`Duplicate search item id: ${parsed.id}`);
        ids.add(parsed.id);
        return parsed;
      }),
    };
  });
  return { groups, ...optional(result, "cursor", string) };
}

function parseItem(value: unknown): SpiritSearchItem {
  const item = record(value, "Search item");
  const id = string(item.id, "Search item id");
  const title = string(item.title, "Search item title");
  if (!id.trim() || !title.trim()) throw new Error("Search items need an id and a title.");
  return {
    id,
    title,
    ...optional(item, "label", string),
    ...optional(item, "description", string),
    ...optional(item, "value", string),
    ...optional(item, "icon", parseHostExtensionTabRuntimeIcon),
    ...optional(item, "checked", boolean),
    ...optional(item, "disabled", boolean),
    ...optional(item, "submenu", (submenu, name) =>
      optional(record(submenu, name), "placeholder", string),
    ),
  };
}

function optional<K extends string, T>(
  source: Record<string, unknown>,
  key: K,
  parse: (value: unknown, name: string) => T,
): { [P in K]?: T } {
  const value = source[key];
  return (value === undefined ? {} : { [key]: parse(value, `Search ${key}`) }) as { [P in K]?: T };
}

function record(value: unknown, name: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${name} must be an object.`);
  }
  return value as Record<string, unknown>;
}

function list(value: unknown, name: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${name} must be an array.`);
  return value;
}

function string(value: unknown, name: string): string {
  if (typeof value !== "string") throw new Error(`${name} must be a string.`);
  return value;
}

function boolean(value: unknown, name: string): boolean {
  if (typeof value !== "boolean") throw new Error(`${name} must be a boolean.`);
  return value;
}
