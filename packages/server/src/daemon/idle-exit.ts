export interface IdleExitControllerOptions {
  graceMs: number | null;
  hasActiveConnections: () => boolean;
  onTrigger: () => void;
  log: (message: string) => void;
}

export class IdleExitController {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private closed = false;

  constructor(private readonly options: IdleExitControllerOptions) {}

  cancel(): void {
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
    this.cancel();
    const graceMs = Math.max(0, this.options.graceMs);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (this.closed || this.options.hasActiveConnections()) {
        return;
      }
      this.options.log(`[spirit-server] no clients remaining after ${graceMs}ms; shutting down`);
      this.options.onTrigger();
    }, graceMs);
    this.timer.unref?.();
  }
}
