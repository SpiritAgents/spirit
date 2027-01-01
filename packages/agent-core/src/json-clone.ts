import type { JsonObject, JsonValue } from "./ports.js";

export function cloneJsonObject(
  value: JsonObject,
  cloneValue: (item: JsonValue) => JsonValue,
): JsonObject {
  const copy: JsonObject = {};
  for (const key of Object.keys(value)) {
    const cloned = cloneValue(value[key]!);
    if (key === "__proto__") {
      // Keep this JSON key as data without invoking the inherited setter.
      Object.defineProperty(copy, key, {
        value: cloned,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    } else {
      copy[key] = cloned;
    }
  }
  return copy;
}
