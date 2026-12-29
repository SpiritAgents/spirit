import { isDeepStrictEqual } from "node:util";
import type { LlmMessage } from "../ports.js";
import type { RuntimeTurnContext } from "./types.js";
import type { ForegroundCompactionRuntime } from "./foreground-compaction.js";
import { settledLength, startSummary, type PreparedSummary } from "./compaction.js";

const BACKGROUND_COMPACTION_THRESHOLD = 0.65;

interface BackgroundJob {
  controller: AbortController;
  prefix: LlmMessage[];
  text: string;
  onProgress?: (text: string) => void;
  ready?: PreparedSummary;
  completion: Promise<PreparedSummary | undefined>;
}

export function coversPrefix(job: BackgroundJob, source: LlmMessage[]) {
  return isDeepStrictEqual(job.prefix, source.slice(0, job.prefix.length));
}

export function adoptPrefix<T>(
  turn: RuntimeTurnContext<T>,
  source: LlmMessage[],
  cut: number,
  prepared: PreparedSummary,
) {
  if (turn.pendingMcpPromptStart !== undefined)
    turn.pendingMcpPromptStart += prepared.history.length - cut;
  return [...prepared.history, ...source.slice(cut)];
}

// Session-owned work never contributes to foreground busy state. The sole
// consumer takes ownership (including cancellation) at a request boundary.
export class BackgroundCompaction {
  private job: BackgroundJob | undefined;

  cancel() {
    this.job?.controller.abort();
    this.job = undefined;
  }

  take(history: LlmMessage[]) {
    if (this.job && !coversPrefix(this.job, history)) this.cancel();
    const job = this.job;
    this.job = undefined;
    return job;
  }

  applyReady<C, S, T>(runtime: ForegroundCompactionRuntime<C, S, T>, turn: RuntimeTurnContext<T>) {
    if (!this.job?.ready) return false;
    const job = this.take(runtime.historyStore);
    if (!job?.ready) return false;
    runtime.historyStore = adoptPrefix(turn, runtime.historyStore, job.prefix.length, job.ready);
    runtime.options.nestedAgentsTracker?.resetForCompaction();
    turn.compactions.push(job.ready.record);
    return true;
  }

  start<C, S, T>(
    runtime: ForegroundCompactionRuntime<C, S, T>,
    tokens: number | undefined,
    turn?: RuntimeTurnContext<T>,
    transcript?: Promise<string | undefined>,
  ) {
    const { contextLength: length, backgroundCompaction } = runtime.options;
    if (
      this.job ||
      !length ||
      length <= 0 ||
      tokens === undefined ||
      !Number.isFinite(tokens) ||
      tokens < length * BACKGROUND_COMPACTION_THRESHOLD ||
      (typeof backgroundCompaction === "function"
        ? !backgroundCompaction()
        : backgroundCompaction === false)
    )
      return;
    const cut = settledLength(runtime.historyStore, turn);
    if (cut < 2) return;
    const prefix = structuredClone(runtime.historyStore.slice(0, cut));
    const controller = new AbortController();
    const job: BackgroundJob = {
      controller,
      prefix,
      text: "",
      completion: startSummary(
        runtime,
        prefix,
        controller,
        false,
        (text) => {
          job.text = text;
          job.onProgress?.(text);
        },
        transcript,
      )
        .then((prepared) => {
          if (
            !prepared.record.summary?.trim() ||
            !prepared.record.droppedMessages ||
            controller.signal.aborted ||
            !coversPrefix(job, runtime.historyStore)
          )
            return undefined;
          if (this.job === job) {
            job.ready = prepared;
            runtime.emitEvent({
              kind: "background-compaction-completed",
              text: prepared.record.summary,
            });
          }
          return prepared;
        })
        .catch(() => undefined)
        .then((result) => {
          if (!result && this.job === job) this.job = undefined;
          return result;
        }),
    };
    this.job = job;
  }
}
