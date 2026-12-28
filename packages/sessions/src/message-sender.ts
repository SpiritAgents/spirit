import type { MessageSender } from "@spiritagent/api/types";

/** Reads a sender from daemon notifications and stored timelines. */
export function readMessageSender(value: unknown): MessageSender | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const { kind, threadId, title } = value as Record<string, unknown>;
  if (kind === "internal") {
    return { kind };
  }
  return kind === "thread" && typeof threadId === "string" && threadId
    ? { kind, threadId, ...(typeof title === "string" && title ? { title } : {}) }
    : undefined;
}

export function spreadMessageSender(value: unknown): { sender?: MessageSender } {
  const sender = readMessageSender(value);
  return sender ? { sender } : {};
}
