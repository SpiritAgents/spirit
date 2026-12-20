type IdentitySnapshotPrimitive = string | number | boolean | null | undefined;

type IdentitySnapshotContainer =
  | {
      kind: "array";
      ref: readonly unknown[];
      frozen: boolean;
      items: IdentitySnapshotChild[];
    }
  | {
      kind: "object";
      ref: Record<string, unknown>;
      frozen: boolean;
      keys: string[];
      values: IdentitySnapshotChild[];
    };

type IdentitySnapshotChild = IdentitySnapshotPrimitive | IdentitySnapshotContainer;

export type IdentitySnapshotNode =
  | { kind: "primitive"; value: IdentitySnapshotPrimitive }
  | IdentitySnapshotContainer;

function isPrimitive(value: unknown): value is IdentitySnapshotPrimitive {
  return (
    value === null ||
    value === undefined ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  );
}

/**
 * Returns true only when `value` is frozen and every own enumerable property is a
 * non-configurable, non-writable data property (no getters that could yield changing values).
 */
function isImmutableDataContainer(value: object): boolean {
  if (!Object.isFrozen(value)) {
    return false;
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  for (const key of Object.keys(descriptors)) {
    const desc = descriptors[key]!;
    if (desc.get !== undefined || desc.set !== undefined || desc.writable || desc.configurable) {
      return false;
    }
  }
  return true;
}

function captureChild(
  value: unknown,
  budget: { remaining: number },
  ancestors: Set<object>,
): { ok: true; child: IdentitySnapshotChild; frozen: boolean } | { ok: false } {
  if (isPrimitive(value)) {
    return { ok: true, child: value, frozen: true };
  }
  if (typeof value !== "object" || value === null) {
    return { ok: false };
  }
  if (budget.remaining <= 0 || ancestors.has(value)) {
    return { ok: false };
  }
  budget.remaining -= 1;

  if (Array.isArray(value)) {
    if (Object.getPrototypeOf(value) !== Array.prototype || "toJSON" in value) {
      return { ok: false };
    }
    ancestors.add(value);
    try {
      const len = value.length;
      const items: IdentitySnapshotChild[] = [];
      let allFrozen = isImmutableDataContainer(value);
      for (let index = 0; index < len; index += 1) {
        const result = captureChild(value[index], budget, ancestors);
        if (!result.ok) {
          return { ok: false };
        }
        items.push(result.child);
        if (!result.frozen) {
          allFrozen = false;
        }
      }
      return {
        ok: true,
        child: { kind: "array", ref: value, frozen: allFrozen, items },
        frozen: allFrozen,
      };
    } finally {
      ancestors.delete(value);
    }
  }

  const proto: unknown = Object.getPrototypeOf(value);
  if ((proto !== Object.prototype && proto !== null) || "toJSON" in value) {
    return { ok: false };
  }
  ancestors.add(value);
  try {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record);
    const values: IdentitySnapshotChild[] = [];
    let allFrozen = isImmutableDataContainer(value);
    for (let index = 0; index < keys.length; index += 1) {
      const result = captureChild(record[keys[index]!], budget, ancestors);
      if (!result.ok) {
        return { ok: false };
      }
      values.push(result.child);
      if (!result.frozen) {
        allFrozen = false;
      }
    }
    return {
      ok: true,
      child: { kind: "object", ref: record, frozen: allFrozen, keys, values },
      frozen: allFrozen,
    };
  } finally {
    ancestors.delete(value);
  }
}

export function captureIdentitySnapshot(
  value: unknown,
  budget: { remaining: number },
): IdentitySnapshotNode | null {
  if (isPrimitive(value)) {
    return { kind: "primitive", value };
  }
  const result = captureChild(value, budget, new Set<object>());
  if (!result.ok) {
    return null;
  }
  return result.child as IdentitySnapshotContainer;
}

function matchesContainer(value: unknown, node: IdentitySnapshotContainer): boolean {
  if (node.frozen && value === node.ref) {
    return true;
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
    const items = node.items;
    for (let index = 0; index < items.length; index += 1) {
      if (!matchesChild(value[index], items[index])) {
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
  const expectedKeys = node.keys;
  const expectedValues = node.values;
  let index = 0;
  for (const key in record) {
    if (!Object.hasOwn(record, key)) {
      continue;
    }
    if (index >= expectedKeys.length || key !== expectedKeys[index]) {
      return false;
    }
    if (!matchesChild(record[key], expectedValues[index])) {
      return false;
    }
    index += 1;
  }
  return index === expectedKeys.length;
}

function matchesChild(value: unknown, expected: IdentitySnapshotChild): boolean {
  if (typeof expected !== "object" || expected === null) {
    return Object.is(value, expected);
  }
  return matchesContainer(value, expected);
}

export function matchesIdentitySnapshot(value: unknown, node: IdentitySnapshotNode): boolean {
  if (node.kind === "primitive") {
    return Object.is(value, node.value);
  }
  return matchesContainer(value, node);
}
