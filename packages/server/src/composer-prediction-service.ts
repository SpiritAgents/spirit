import { randomUUID } from "node:crypto";
import type { ComposerPrediction } from "@spiritagent/api/types";
import type { ComposerPredictionResult } from "@spiritagent/agent-core";

export interface PredictionSource {
  sourceTurnId: string;
  endedAt: number;
}

const catchUpWindowMs = 3 * 24 * 60 * 60 * 1000;
interface PredictionHost {
  readSource(): PredictionSource | undefined;
  writeSource(source: PredictionSource | null): void;
  ready(): boolean;
  enabled(): Promise<boolean>;
  sample(signal: AbortSignal, completed: boolean): Promise<ComposerPredictionResult>;
  publish(prediction: ComposerPrediction | null): void;
}

// One coordinator per live session. Only the turn identity and age survive
// eviction. No synthetic prompts or generated suggestions enter the archive.
export class ComposerPredictionService {
  private readonly clients = new Set<string>();
  private current: PredictionSource | undefined;
  private completed = false;
  private cached: ComposerPrediction | null | undefined;
  private pending: AbortController | undefined;
  private scheduled: NodeJS.Immediate | undefined;

  constructor(private readonly host: PredictionHost) {
    try {
      this.current = host.readSource();
    } catch {
      // Missing prediction metadata must not prevent a session from opening.
    }
  }

  private writeSource(source: PredictionSource | null): void {
    try {
      this.host.writeSource(source);
    } catch {
      // Catch-up is optional. A storage error must not interrupt the turn scheduler.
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
    if (this.current) this.writeSource(null);
    this.current = undefined;
    if (this.cached) this.host.publish(null);
    this.cached = undefined;
  }

  settled(completed: boolean): void {
    this.invalidate();
    this.current = { sourceTurnId: randomUUID(), endedAt: Date.now() };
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

  private isCurrent(source: PredictionSource): boolean {
    if (source !== this.current) return false;
    if (Date.now() - source.endedAt <= catchUpWindowMs) return true;
    this.invalidate();
    return false;
  }

  private async run(): Promise<void> {
    const source = this.current;
    if (!source || !this.isCurrent(source) || !this.clients.size || !this.host.ready()) return;
    const task = new AbortController();
    this.pending = task;
    const timer = setTimeout(() => task.abort(), 30_000);
    timer.unref();
    try {
      const enabled = await this.host.enabled();
      if (
        task.signal.aborted ||
        !this.isCurrent(source) ||
        !this.clients.size ||
        !this.host.ready()
      )
        return;
      if (this.cached !== undefined) {
        this.host.publish(enabled ? this.cached : null);
        return;
      }
      if (!enabled) return;
      const result = await this.host.sample(task.signal, this.completed);
      if (task.signal.aborted || !this.isCurrent(source) || !this.host.ready()) return;
      if (!result.suggestion) {
        this.cached = null;
        return;
      }
      if (
        !(await this.host.enabled()) ||
        task.signal.aborted ||
        !this.isCurrent(source) ||
        !this.host.ready()
      )
        return;
      this.cached = { sourceTurnId: source.sourceTurnId, suggestion: result.suggestion };
      this.host.publish(this.cached);
    } catch {
      // Prediction failures cannot fail a foreground turn or start a retry loop.
    } finally {
      clearTimeout(timer);
      if (this.pending === task) this.pending = undefined;
    }
  }
}
