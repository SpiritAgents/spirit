export type IdentitySnapshotNode =
  | { kind: "primitive"; value: string | number | boolean | null | undefined }
  | { kind: "array"; items: IdentitySnapshotNode[] }
  | { kind: "object"; keys: string[]; values: IdentitySnapshotNode[] };

export function captureIdentitySnapshot(
  value: unknown,
  budget: { remaining: number },
): IdentitySnapshotNode | null {
  if (
    value === null ||
    value === undefined ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return { kind: "primitive", value };
  }
  if (typeof value !== "object") {
    return null;
  }
  if (budget.remaining <= 0) {
    return null;
  }
  budget.remaining -= 1;
  if (Array.isArray(value)) {
    if (Object.getPrototypeOf(value) !== Array.prototype || "toJSON" in value) {
      return null;
    }
    const items: IdentitySnapshotNode[] = [];
    for (let index = 0; index < value.length; index += 1) {
      const child = captureIdentitySnapshot(value[index], budget);
      if (!child) {
        return null;
      }
      items.push(child);
    }
    return { kind: "array", items };
  }
  const proto: unknown = Object.getPrototypeOf(value);
  if ((proto !== Object.prototype && proto !== null) || "toJSON" in value) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  const values: IdentitySnapshotNode[] = [];
  for (let index = 0; index < keys.length; index += 1) {
    const child = captureIdentitySnapshot(record[keys[index]!], budget);
    if (!child) {
      return null;
    }
    values.push(child);
  }
  return { kind: "object", keys, values };
}

export function matchesIdentitySnapshot(value: unknown, node: IdentitySnapshotNode): boolean {
  if (node.kind === "primitive") {
    return Object.is(value, node.value);
  }
  if (typeof value !== "object" || value === null) {
    return false;
  }
  if (node.kind === "array") {
    if (
      !Array.isArray(value) ||
      value.length !== node.items.length ||
      Object.getPrototypeOf(value) !== Array.prototype ||
      "toJSON" in value
    ) {
      return false;
    }
    for (let index = 0; index < node.items.length; index += 1) {
      if (!matchesIdentitySnapshot(value[index], node.items[index]!)) {
        return false;
      }
    }
    return true;
  }
  if (Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  if ((proto !== Object.prototype && proto !== null) || "toJSON" in value) {
    return false;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== node.keys.length) {
    return false;
  }
  for (let index = 0; index < keys.length; index += 1) {
    const key = keys[index]!;
    if (key !== node.keys[index] || !matchesIdentitySnapshot(record[key], node.values[index]!)) {
      return false;
    }
  }
  return true;
}
