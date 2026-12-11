/** Runtime-neutral ModelRef helpers and model context-length parsing. */

export interface ModelRef {
  providerId: string;
  name: string;
}

export function emptyModelRef(): ModelRef {
  return { providerId: "", name: "" };
}

export function isEmptyModelRef(ref: ModelRef | undefined): boolean {
  return !ref?.providerId?.trim() || !ref?.name?.trim();
}

export function modelRefsEqual(a: ModelRef | undefined, b: ModelRef | undefined): boolean {
  if (!a || !b) {
    return false;
  }
  return a.providerId === b.providerId && a.name === b.name;
}

export function modelRefKey(ref: ModelRef): string {
  return `${ref.providerId}::${ref.name}`;
}

export function parseModelContextLength(value: unknown): number | undefined {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    !Number.isInteger(value) ||
    value <= 0
  ) {
    return undefined;
  }

  return value;
}
