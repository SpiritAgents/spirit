export function clonePlainJsonValue<T>(value: T): T {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => clonePlainJsonValue(item)) as T;
  }
  const copy: Record<string, unknown> = {};
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    const cloned = clonePlainJsonValue(record[key]);
    if (key === "__proto__") {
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
  return copy as T;
}
