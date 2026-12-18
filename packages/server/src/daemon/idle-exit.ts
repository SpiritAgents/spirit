export interface IdleExitControllerOptions {
  graceMs: number | null;
  hasActiveConnections: () => boolean;
  onTrigger: () => void;
  log: (message: string) => void;
}

export class IdleExitController {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private closed = false;
  private holds = 0;
  private waiting = false;

  constructor(private readonly options: IdleExitControllerOptions) {}

  /** A scheduled exit resumes only after the last background owner releases its hold. */
  keepAlive(): () => void {
    if (this.closed) throw new Error("The daemon is shutting down.");
    this.holds++;
    this.clearTimer();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.holds--;
      if (!this.holds && this.waiting) this.schedule();
    };
  }

  cancel(): void {
    this.waiting = false;
    this.clearTimer();
  }

  private clearTimer(): void {
    if (this.timer === undefined) {
      return;
    }
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  markClosed(): void {
    this.closed = true;
    this.cancel();
  }

  schedule(): void {
    if (this.options.graceMs === null || this.closed) {
      return;
    }
    this.clearTimer();
    this.waiting = true;
    if (this.holds) return;
    const graceMs = Math.max(0, this.options.graceMs);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.waiting = false;
      if (this.closed || this.options.hasActiveConnections()) {
        return;
      }
      this.options.log(`[spirit-server] no clients remaining after ${graceMs}ms; shutting down`);
      this.options.onTrigger();
    }, graceMs);
    this.timer.unref?.();
  }
}
