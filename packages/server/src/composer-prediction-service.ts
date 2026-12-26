import { randomUUID } from "node:crypto";
import type { ComposerPrediction } from "@spiritagent/api/types";
import type { ComposerPredictionResult } from "@spiritagent/agent-core";
import type { StoredComposerPrediction } from "@spiritagent/sessions/store/session-store";

const catchUpWindowMs = 3 * 24 * 60 * 60 * 1000;
interface PredictionHost {
  readSource(): StoredComposerPrediction | undefined;
  writeSource(source: StoredComposerPrediction | null): void;
  ready(needsModel: boolean): boolean;
  enabled(): Promise<boolean>;
  sample(signal: AbortSignal, completed: boolean): Promise<ComposerPredictionResult>;
  publish(prediction: ComposerPrediction | null): void;
}

// One result per settled turn, independent of the model selected for the next turn.
// Neither the synthetic prompt nor its result belongs in conversation history.
export class ComposerPredictionService {
  private readonly clients = new Set<string>();
  private current: StoredComposerPrediction | undefined;
  private storageUncertain = false;
  private completed = false;
  private pending: AbortController | undefined;
  private scheduled: NodeJS.Immediate | undefined;

  constructor(private readonly host: PredictionHost) {
    try {
      this.current = host.readSource();
    } catch {
      // A failed read can hide a stored suggestion that still needs invalidation.
      this.storageUncertain = true;
    }
  }

  private writeSource(source: StoredComposerPrediction | null): void {
    try {
      this.host.writeSource(source);
      this.storageUncertain = false;
    } catch {
      // Catch-up is optional. A storage error must not interrupt the turn scheduler.
      this.storageUncertain = true;
    }
  }

  interest(clientId: string, active: boolean): void {
    if (!active) {
      this.clients.delete(clientId);
      return;
    }
    this.clients.add(clientId);
    this.schedule();
  }

  invalidate(): void {
    this.stop();
    if (this.current || this.storageUncertain) this.writeSource(null);
    if (this.current?.suggestion) this.host.publish(null);
    this.current = undefined;
  }

  settled(completed: boolean, suggestion?: string | null): void {
    this.invalidate();
    this.current = {
      sourceTurnId: randomUUID(),
      endedAt: Date.now(),
      ...(completed && suggestion !== undefined ? { suggestion: suggestion?.trim() || null } : {}),
    };
    this.completed = completed;
    this.writeSource(this.current);
    this.schedule();
  }

  stop(): void {
    clearImmediate(this.scheduled);
    this.scheduled = undefined;
    this.pending?.abort();
    this.pending = undefined;
  }

  schedule(): void {
    if (!this.current || !this.clients.size || this.pending || this.scheduled) return;
    // Let the scheduler drain queued turns and background wakeups first.
    this.scheduled = setImmediate(() => {
      this.scheduled = undefined;
      void this.run();
    });
  }

  private async run(): Promise<void> {
    const source = this.current;
    if (!source || !this.clients.size) return;
    const needsModel = source.suggestion === undefined;
    if (!this.host.ready(needsModel)) return;
    const task = new AbortController();
    this.pending = task;
    const current = () =>
      !task.signal.aborted && source === this.current && this.host.ready(needsModel);
    let timer: NodeJS.Timeout | undefined;
    try {
      const enabled = await this.host.enabled();
      if (!current() || !this.clients.size) return;
      const { sourceTurnId, suggestion } = source;
      if (suggestion !== undefined) {
        this.host.publish(enabled && suggestion !== null ? { sourceTurnId, suggestion } : null);
        return;
      }
      // The window limits starting new work, never the lifetime of a completed result.
      if (!enabled || Date.now() - source.endedAt > catchUpWindowMs) return;
      timer = setTimeout(() => task.abort(), 30_000);
      timer.unref();
      const result = await this.host.sample(task.signal, this.completed);
      if (!current()) return;
      if (result.outcome === "abstained") {
        source.suggestion = null;
      } else if (result.outcome === "suggested" && result.suggestion) {
        source.suggestion = result.suggestion;
      } else {
        return;
      }
      this.writeSource(source);
      if (source.suggestion && (await this.host.enabled()) && current() && this.clients.size) {
        this.host.publish({ sourceTurnId, suggestion: source.suggestion });
      }
    } catch {
      // Prediction failures cannot fail a foreground turn or start a retry loop.
    } finally {
      clearTimeout(timer);
      if (this.pending === task) this.pending = undefined;
    }
  }
}
