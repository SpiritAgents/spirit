import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { channel } from "node:diagnostics_channel";
import type { LlmStreamEvent, RuntimeEvent } from "@spiritagent/agent-core";
import type { ProviderStreamEvent, ProviderTurnPurpose } from "@spiritagent/provider";
import { streamLog, type StreamLog } from "./stream-log.js";
import { observeResponse, TransportStats } from "./stream-transport.js";

const active = new AsyncLocalStorage<StreamRequest>();
const sampleMs = 5000;
const keepAfterMs = 60_000;
const knownParts = new Set([
  "start",
  "start-step",
  "finish-step",
  "finish",
  "abort",
  "error",
  "usage",
  "text-start",
  "text-delta",
  "text-end",
  "reasoning-start",
  "reasoning-delta",
  "reasoning-end",
  "tool-input-start",
  "tool-input-delta",
  "tool-input-end",
  "tool-call",
  "tool-result",
  "tool-error",
  "tool-call-preview",
  "provider-tool",
  "tool",
  "session-title",
  "plan",
]);
const reasons = new Set([
  "stop",
  "tool-calls",
  "length",
  "content-filter",
  "error",
  "other",
  "end_turn",
  "max_tokens",
  "cancelled",
]);
const purposes = new Set([
  "agent",
  "utility",
  "dream-collector",
  "compaction-summary",
  "composer-prediction",
  "process-group-title",
  "session-title",
  "worktree-naming",
  "harness",
]);

class Counts {
  total = 0;
  lastAt = 0;
  byType: Record<string, number> = {};
  add(type: string) {
    const key = knownParts.has(type) ? type : "other";
    this.byType[key] = (this.byType[key] ?? 0) + 1;
    this.total++;
    this.lastAt = Date.now();
  }
}

channel("spirit.provider.sdk-part").subscribe((part) => {
  if (typeof part === "string") active.getStore()?.sdk.add(part);
});

export function observingFetch(base: typeof fetch): typeof fetch {
  return async (input, init) => {
    const request = active.getStore();
    if (!request || request.closed) return base(input, init);
    const stats = request.startHttp();
    try {
      const response = await base(input, init);
      const observed = observeResponse(response, stats);
      // Only SSE bodies are wrapped. Concurrent uploads can finish in any order.
      request.finishHttp(stats, observed !== response);
      return observed;
    } catch (error) {
      stats.state = "fetch-error";
      request.finishHttp(stats, false);
      throw error;
    }
  };
}

interface Identity {
  sessionId: string;
  turnId: string;
  roundId: number;
  purpose: string;
  trigger: string;
}

class ToolProgress {
  chars = 0;
  whitespace = 0;
  repeats = 0;
  lastChangeAt = 0;
  complete = false;
  jsonValid: boolean | undefined;
  dispatched = false;
  execute = false;
  #args: string | undefined;
  #deltaLength = 0;
  #sameLength = 0;
  #sampleChars = 0;
  #sampleWhitespace = 0;
  #dirty = false;

  update(args: string, done: boolean) {
    // Reading cumulative preview contents here can flatten every queued prefix.
    // Only equal-length deltas can repeat, so a run length suffices until sampling.
    const delta = args.length - this.chars;
    if (delta !== 0) {
      this.lastChangeAt = Date.now();
      this.#sameLength = delta === this.#deltaLength ? Math.min(128, this.#sameLength + 1) : 0;
      this.#deltaLength = delta;
      this.chars = args.length;
    }
    this.#args = args;
    this.#dirty = true;
    this.complete = done;
  }

  finish(raw: string | undefined, parsed: object) {
    let args: string | undefined;
    try {
      args = raw ?? JSON.stringify(parsed);
    } catch {
      // A malformed extension result must not break the turn.
    }
    this.complete = true;
    if (args === this.#args) return;
    this.lastChangeAt = Date.now();
    this.#args = args;
    this.chars = args?.length ?? 0;
    this.#sameLength = 0;
    this.#dirty = true;
  }

  private inspect(args: string | undefined) {
    this.whitespace = this.repeats = 0;
    this.jsonValid = undefined;
    if (args === undefined) return;
    const spaces = /\s/gu;
    while (spaces.test(args)) this.whitespace++;
    const size = this.#deltaLength;
    if (size > 0 && size <= 128 && this.#sameLength) {
      const tail = args.slice(-size);
      for (let end = args.length - size; this.repeats < this.#sameLength; end -= size) {
        if (args.slice(end - size, end) !== tail) break;
        this.repeats++;
      }
    }
    if (args.length <= 262144) {
      try {
        JSON.parse(args);
        this.jsonValid = true;
      } catch {
        this.jsonValid = false;
      }
    }
  }

  sample() {
    if (this.#dirty) this.inspect(this.#args);
    this.#dirty = false;
    const newChars = this.chars - this.#sampleChars;
    const newWhitespace = this.whitespace - this.#sampleWhitespace;
    this.#sampleChars = this.chars;
    this.#sampleWhitespace = this.whitespace;
    return { ...this, newChars, newWhitespace };
  }
}

export class StreamRequest {
  readonly sdk = new Counts();
  readonly provider = new Counts();
  readonly requestId = randomUUID();
  readonly startedAt = Date.now();
  private readonly timer: NodeJS.Timeout;
  private readonly buffered: string[] = [];
  private readonly queued = new WeakMap<LlmStreamEvent, number>();
  private readonly tools = new Map<string, ToolProgress>();
  private readonly queue = {
    enqueued: 0,
    consumed: 0,
    lastEnqueuedAt: 0,
    lastConsumedAt: 0,
    oldestAt: 0,
  };
  private readonly presentation = { previews: 0, lastPreviewAt: 0, starts: 0, lastStartAt: 0 };
  private readonly timeout = {
    checks: 0,
    reasons: {} as Record<string, number>,
    checkedAt: 0,
    limitMs: 0,
    idleMs: 0,
    decision: "not-checked",
  };
  private lastSample = Date.now();
  private attempt = 0;
  private readonly http = { started: 0, pending: 0, nonStream: 0, failed: 0 };
  private transport: TransportStats | undefined;
  private detachAbort: (() => void) | undefined;
  private reason = "";
  private hasUsage = false;
  private streamError = false;
  closed = false;

  constructor(
    readonly identity: Identity,
    private readonly log: StreamLog,
    private readonly session: StreamDiagnostics,
  ) {
    this.write("start");
    this.timer = setInterval(() => this.sample(), sampleMs);
    this.timer.unref();
  }

  private write(kind: string, fields: object = {}, buffer = false) {
    const line =
      JSON.stringify({
        ...this.identity,
        requestId: this.requestId,
        at: Date.now(),
        startedAt: this.startedAt,
        kind,
        attempt: this.attempt,
        ...fields,
      }) + "\n";
    if (buffer) this.buffered.push(line);
    else this.log.append(line);
  }

  startHttp() {
    this.http.pending++;
    return Object.assign(new TransportStats(), { httpId: ++this.http.started });
  }

  finishHttp(stats: TransportStats & { httpId: number }, streaming: boolean) {
    if (this.closed) return;
    this.http.pending--;
    if (!streaming) {
      if (stats.state === "fetch-error") this.http.failed++;
      else this.http.nonStream++;
      const { httpId, status, state } = stats;
      this.write("http", { httpId, status, state });
      return;
    }
    if (this.transport) this.write("attempt", { transport: this.transport });
    this.attempt++;
    this.transport = stats;
  }

  cancelOnAbort(signal: AbortSignal) {
    const cancel = () => this.close("cancelled");
    if (signal.aborted) return cancel();
    signal.addEventListener("abort", cancel, { once: true });
    this.detachAbort = () => signal.removeEventListener("abort", cancel);
  }

  run(action: () => void) {
    active.run(this, action);
  }

  /** Async generators inherit the context of each next(), including after a yield. */
  observe(stream: AsyncIterable<ProviderStreamEvent>): AsyncIterable<ProviderStreamEvent> {
    const iterator = stream[Symbol.asyncIterator]();
    return {
      [Symbol.asyncIterator]: () => ({
        next: () => active.run(this, () => iterator.next()),
        ...(iterator.return ? { return: () => active.run(this, () => iterator.return!()) } : {}),
      }),
    };
  }

  record(event: ProviderStreamEvent) {
    if (this.closed) return;
    this.provider.add(event.type);
    if (event.type === "tool-call-preview") {
      let tool = this.tools.get(event.toolCallId);
      if (!tool) {
        if (this.tools.size >= 32) return;
        tool = new ToolProgress();
        this.tools.set(event.toolCallId, tool);
      }
      tool.execute = event.toolName === "execute";
      tool.update(event.argumentsJson, event.done === true);
    } else if (event.type === "finish") {
      this.finishReason(event.result.finishReason);
      for (const call of event.result.assistant.toolCalls ?? []) {
        let tool = this.tools.get(call.id);
        if (!tool && this.tools.size < 32) {
          tool = new ToolProgress();
          this.tools.set(call.id, tool);
        }
        if (tool) {
          tool.execute = call.name === "execute";
          tool.finish(call.rawArguments, call.arguments);
        }
      }
    } else if (event.type === "error") this.streamError = true;
  }

  finishReason(value: string) {
    this.reason = reasons.has(value) ? value : "other";
  }
  measured() {
    this.hasUsage = true;
  }

  enqueue(event: LlmStreamEvent) {
    const now = Date.now();
    this.queued.set(event, now);
    this.queue.enqueued++;
    this.queue.lastEnqueuedAt = now;
    this.queue.oldestAt ||= now;
  }
  consume(_event: LlmStreamEvent, next: LlmStreamEvent | undefined) {
    this.queue.consumed++;
    this.queue.lastConsumedAt = Date.now();
    this.queue.oldestAt = next ? (this.queued.get(next) ?? 0) : 0;
  }
  check(decision: string, limit: number, idle = 0) {
    this.timeout.checks++;
    this.timeout.reasons[decision] = (this.timeout.reasons[decision] ?? 0) + 1;
    this.timeout.checkedAt = Date.now();
    this.timeout.limitMs = limit;
    this.timeout.decision = decision;
    this.timeout.idleMs = idle;
  }
  preview() {
    this.presentation.previews++;
    this.presentation.lastPreviewAt = Date.now();
  }
  dispatch(id: string) {
    const tool = this.tools.get(id);
    if (!tool) return;
    tool.dispatched = true;
    this.presentation.starts++;
    this.presentation.lastStartAt = Date.now();
  }

  private sample(outcome?: string) {
    const now = Date.now();
    const long = now - this.startedAt >= keepAfterMs;
    if (long || outcome) {
      if (
        long ||
        outcome !== "completed" ||
        (this.reason && !["stop", "tool-calls", "end_turn"].includes(this.reason))
      ) {
        for (const line of this.buffered) this.log.append(line);
      }
      this.buffered.length = 0;
    }
    this.write(
      outcome ? "end" : "sample",
      {
        outcome,
        durationMs: now - this.startedAt,
        timerLagMs: Math.max(0, now - this.lastSample - sampleMs),
        http: this.http,
        transport: this.transport,
        sdk: this.sdk,
        provider: this.provider,
        queue: this.queue,
        timeout: this.timeout,
        poll: this.session.pump,
        presentation: this.presentation,
        tools: Array.from(this.tools.values(), (t) => t.sample()),
        finishReason: this.reason,
        hasUsage: this.hasUsage,
      },
      !outcome && !long,
    );
    this.lastSample = now;
  }

  close(outcome: "completed" | "failed" | "cancelled") {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.timer);
    this.detachAbort?.();
    this.detachAbort = undefined;
    this.sample(
      this.timeout.decision === "expired" ? "timeout" : this.streamError ? "failed" : outcome,
    );
    if (this.session.release(this) && outcome === "completed") {
      // Approval and ordinary dispatch can happen after the provider stream closes.
      let index = 0;
      for (const [id, tool] of this.tools) {
        if (tool.complete && !tool.dispatched)
          this.session.awaitDispatch(id, this.identity, this.requestId, index);
        index++;
      }
    }
    this.tools.clear();
  }
}

export class StreamDiagnostics {
  readonly pump = {
    phase: "idle",
    since: 0,
    lastTickAt: 0,
    lastBroadcastAt: 0,
    broadcastSequence: 0,
    lastAckAt: 0,
    ackSequence: 0,
  };
  private readonly turns = new WeakMap<object, { id: string; round: number }>();
  private readonly waiting = new Map<
    string,
    { identity: Identity; requestId: string; toolIndex: number }
  >();
  private foreground: StreamRequest | undefined;
  private readonly requests = new Set<StreamRequest>();
  private lastTurn: string = randomUUID();
  constructor(
    private readonly dataDir: string,
    private readonly sessionId: string,
  ) {}

  poll(phase: string) {
    this.pump.phase = phase;
    this.pump.since = Date.now();
    if (phase === "queued") this.pump.lastTickAt = this.pump.since;
  }

  event(event: RuntimeEvent<unknown>) {
    // Streaming rounds begin before task delivery. Idle delivery or late delivery
    // after cancellation must not label the next user request.
    if (event.kind === "background-task-notification" && !event.restored && this.foreground)
      this.foreground.identity.trigger = "background-notification";
    if (event.kind === "streaming-tool-preview") this.foreground?.preview();
    if (event.kind === "tool-call-started") {
      this.foreground?.dispatch(event.toolCallId);
      const link = this.waiting.get(event.toolCallId);
      if (link) {
        this.waiting.delete(event.toolCallId);
        streamLog(this.dataDir).append(
          JSON.stringify({
            ...link.identity,
            requestId: link.requestId,
            kind: "dispatch",
            toolIndex: link.toolIndex,
            at: Date.now(),
          }) + "\n",
        );
      }
    }
  }

  begin(turn: object, purpose: ProviderTurnPurpose | "harness") {
    let cursor = this.turns.get(turn);
    if (!cursor) {
      cursor = { id: randomUUID(), round: 0 };
      this.turns.set(turn, cursor);
    }
    this.lastTurn = cursor.id;
    cursor.round++;
    this.foreground = this.create(
      purpose,
      cursor.round,
      cursor.round > 1 ? "continuation" : "turn",
    );
    return this.foreground;
  }

  private create(purpose: string, roundId: number, trigger: string) {
    const request = new StreamRequest(
      {
        sessionId: this.sessionId,
        turnId: this.lastTurn,
        roundId,
        purpose: purposes.has(purpose) ? purpose : "other",
        trigger,
      },
      streamLog(this.dataDir),
      this,
    );
    this.requests.add(request);
    return request;
  }

  provider(purpose: ProviderTurnPurpose, signal?: AbortSignal) {
    const current = active.getStore();
    if (current && current === this.foreground && purpose === current.identity.purpose)
      return { request: current, owns: false };
    const request = this.create(purpose, 0, "fork");
    if (signal) request.cancelOnAbort(signal);
    return { request, owns: true };
  }

  dispose() {
    for (const request of this.requests) request.close("cancelled");
    this.waiting.clear();
  }

  release(request: StreamRequest) {
    this.requests.delete(request);
    if (this.foreground !== request) return false;
    this.foreground = undefined;
    return true;
  }

  awaitDispatch(id: string, identity: Identity, requestId: string, toolIndex: number) {
    if (this.waiting.size >= 128) this.waiting.delete(this.waiting.keys().next().value!);
    this.waiting.set(id, { identity, requestId, toolIndex });
  }
}
