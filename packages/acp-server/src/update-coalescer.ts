import type * as schema from "@agentclientprotocol/sdk";

export type SessionUpdateSender = (notification: schema.SessionNotification) => Promise<void>;

export interface SessionUpdateCoalescerOptions {
  /** Max characters accumulated in a text/thought chunk before flushing immediately. Default: 4096. */
  maxTextChunkChars?: number;
  /** Coalescing interval for cumulative output-only `tool_call_update` frames. Default: 50ms. */
  outputFlushIntervalMs?: number;
  /** Error callback for rejected `sessionUpdate` writes. */
  onError?: (error: unknown) => void;
}

const DEFAULT_MAX_TEXT_CHUNK_CHARS = 4096;
const DEFAULT_OUTPUT_FLUSH_INTERVAL_MS = 50;

type TextChunkKind = "agent_message_chunk" | "agent_thought_chunk";

interface SessionBuffer {
  pendingText: { kind: TextChunkKind; text: string } | undefined;
  textMicrotaskScheduled: boolean;
  pendingToolOutputs: Map<string, schema.SessionNotification>;
  outputTimer: ReturnType<typeof setTimeout> | undefined;
  inFlightWrites: Set<Promise<void>>;
}

function asCoalesceableTextChunk(
  update: schema.SessionNotification["update"],
): { kind: TextChunkKind; text: string } | undefined {
  if (
    (update.sessionUpdate !== "agent_message_chunk" &&
      update.sessionUpdate !== "agent_thought_chunk") ||
    update["_meta"] !== undefined
  ) {
    return undefined;
  }
  const content = update.content;
  if (
    content.type !== "text" ||
    content["_meta"] !== undefined ||
    content.annotations !== undefined
  ) {
    return undefined;
  }
  return { kind: update.sessionUpdate, text: content.text };
}

function asCoalesceableToolOutputToolCallId(
  update: schema.SessionNotification["update"],
): string | undefined {
  if (update.sessionUpdate !== "tool_call_update") {
    return undefined;
  }
  if (
    update.status !== undefined ||
    update.title !== undefined ||
    update.kind !== undefined ||
    update.locations !== undefined ||
    update.rawInput !== undefined ||
    update.rawOutput !== undefined ||
    update["_meta"] !== undefined ||
    !Array.isArray(update.content)
  ) {
    return undefined;
  }
  return update.toolCallId;
}

/**
 * Coalesces rapid ACP `session/update` notifications per session while preserving strict
 * causal ordering across barriers (tool calls, status transitions, permission prompts,
 * turn completion, errors, cancellation, and shutdown).
 */
export class SessionUpdateCoalescer {
  private readonly send: SessionUpdateSender;
  private readonly maxTextChunkChars: number;
  private readonly outputFlushIntervalMs: number;
  private readonly onError: (error: unknown) => void;
  private readonly buffers = new Map<string, SessionBuffer>();
  private disposed = false;

  constructor(send: SessionUpdateSender, options?: SessionUpdateCoalescerOptions) {
    this.send = send;
    this.maxTextChunkChars = options?.maxTextChunkChars ?? DEFAULT_MAX_TEXT_CHUNK_CHARS;
    this.outputFlushIntervalMs = options?.outputFlushIntervalMs ?? DEFAULT_OUTPUT_FLUSH_INTERVAL_MS;
    this.onError =
      options?.onError ??
      ((err: unknown) => {
        console.error("Failed to send session update:", err);
      });
  }

  enqueue(notification: schema.SessionNotification): void {
    if (this.disposed) {
      return;
    }
    const sessionId = notification.sessionId;
    const buf = this.getOrCreateBuffer(sessionId);

    const textChunk = asCoalesceableTextChunk(notification.update);
    if (textChunk) {
      if (textChunk.text.length === 0) {
        return;
      }
      if (buf.pendingToolOutputs.size > 0) {
        this.flushToolOutputsSync(buf);
      }
      if (buf.pendingText && buf.pendingText.kind !== textChunk.kind) {
        this.flushTextSync(sessionId, buf);
      }
      if (buf.pendingText) {
        buf.pendingText.text += textChunk.text;
      } else {
        buf.pendingText = { kind: textChunk.kind, text: textChunk.text };
      }
      if (buf.pendingText.text.length >= this.maxTextChunkChars) {
        this.flushTextSync(sessionId, buf);
      } else if (!buf.textMicrotaskScheduled) {
        buf.textMicrotaskScheduled = true;
        queueMicrotask(() => {
          buf.textMicrotaskScheduled = false;
          if (!this.disposed && this.buffers.get(sessionId) === buf) {
            this.flushTextSync(sessionId, buf);
          }
        });
      }
      return;
    }

    const toolOutputCallId = asCoalesceableToolOutputToolCallId(notification.update);
    if (toolOutputCallId !== undefined) {
      if (buf.pendingText) {
        this.flushTextSync(sessionId, buf);
      }
      buf.pendingToolOutputs.set(toolOutputCallId, notification);
      if (this.outputFlushIntervalMs <= 0) {
        this.flushToolOutputsSync(buf);
      } else if (!buf.outputTimer) {
        buf.outputTimer = setTimeout(() => {
          buf.outputTimer = undefined;
          if (!this.disposed && this.buffers.get(sessionId) === buf) {
            this.flushToolOutputsSync(buf);
          }
        }, this.outputFlushIntervalMs);
      }
      return;
    }

    // Non-coalesceable barrier event: flush any buffered chunks first to preserve exact order.
    this.flushBuffersSync(sessionId, buf);
    this.dispatchWrite(buf, notification);
  }

  /**
   * Flushes all buffered updates for `sessionId` synchronously and awaits all writes
   * initiated up to this barrier point.
   */
  async flush(sessionId: string): Promise<void> {
    const buf = this.buffers.get(sessionId);
    if (!buf) {
      return;
    }
    this.flushBuffersSync(sessionId, buf);
    if (buf.inFlightWrites.size > 0) {
      await Promise.all(Array.from(buf.inFlightWrites));
    }
  }

  async flushAll(): Promise<void> {
    await Promise.all(Array.from(this.buffers.keys(), (sessionId) => this.flush(sessionId)));
  }

  deleteSession(sessionId: string): void {
    const buf = this.buffers.get(sessionId);
    if (!buf) {
      return;
    }
    if (buf.outputTimer) {
      clearTimeout(buf.outputTimer);
      buf.outputTimer = undefined;
    }
    buf.pendingText = undefined;
    buf.pendingToolOutputs.clear();
    this.buffers.delete(sessionId);
  }

  dispose(): void {
    this.disposed = true;
    for (const buf of this.buffers.values()) {
      if (buf.outputTimer) {
        clearTimeout(buf.outputTimer);
        buf.outputTimer = undefined;
      }
      buf.pendingText = undefined;
      buf.pendingToolOutputs.clear();
    }
    this.buffers.clear();
  }

  private getOrCreateBuffer(sessionId: string): SessionBuffer {
    let buf = this.buffers.get(sessionId);
    if (!buf) {
      buf = {
        pendingText: undefined,
        textMicrotaskScheduled: false,
        pendingToolOutputs: new Map(),
        outputTimer: undefined,
        inFlightWrites: new Set(),
      };
      this.buffers.set(sessionId, buf);
    }
    return buf;
  }

  private flushBuffersSync(sessionId: string, buf: SessionBuffer): void {
    this.flushTextSync(sessionId, buf);
    this.flushToolOutputsSync(buf);
  }

  private flushTextSync(sessionId: string, buf: SessionBuffer): void {
    const pending = buf.pendingText;
    if (!pending) {
      return;
    }
    buf.pendingText = undefined;
    this.dispatchWrite(buf, {
      sessionId,
      update: {
        sessionUpdate: pending.kind,
        content: {
          type: "text",
          text: pending.text,
        },
      },
    } as schema.SessionNotification);
  }

  private flushToolOutputsSync(buf: SessionBuffer): void {
    if (buf.outputTimer) {
      clearTimeout(buf.outputTimer);
      buf.outputTimer = undefined;
    }
    if (buf.pendingToolOutputs.size === 0) {
      return;
    }
    const updates = Array.from(buf.pendingToolOutputs.values());
    buf.pendingToolOutputs.clear();
    for (const notification of updates) {
      this.dispatchWrite(buf, notification);
    }
  }

  private dispatchWrite(buf: SessionBuffer, notification: schema.SessionNotification): void {
    let writePromise: Promise<void>;
    try {
      writePromise = this.send(notification).catch((err: unknown) => {
        this.onError(err);
      });
    } catch (err) {
      this.onError(err);
      return;
    }
    buf.inFlightWrites.add(writePromise);
    void writePromise.finally(() => {
      buf.inFlightWrites.delete(writePromise);
    });
  }
}
