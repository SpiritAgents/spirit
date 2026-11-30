import { randomUUID } from "node:crypto";

const SESSION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

export function createSessionId(): string {
  return randomUUID();
}

export function isSessionId(value: string): boolean {
  return SESSION_ID_PATTERN.test(value);
}

/** Session IDs name directories, so anything that is not a canonical UUID is rejected. */
export function assertSessionId(value: string): string {
  if (!isSessionId(value)) {
    throw new Error(`Invalid session ID: ${value}`);
  }
  return value;
}
