/**
 * Serializes asynchronous tasks in FIFO order while isolating failures so a rejected task
 * never poisons subsequent queued work.
 */
export class AsyncSerialQueue {
  private tail: Promise<void> = Promise.resolve();

  enqueue<T>(work: () => Promise<T> | T): Promise<T> {
    const run = (): Promise<T> | T => work();
    const result = this.tail.then(run, run);
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  /** Resolves once all tasks queued prior to this call have settled. */
  drain(): Promise<void> {
    return this.tail;
  }

  /**
   * Interop adapter for collaborators that serialize via `(getTail, setTail)` hooks.
   * Keeps externally chained promises on the same FIFO tail with error isolation.
   */
  tailAccessors(): { getTail: () => Promise<void>; setTail: (tail: Promise<void>) => void } {
    return {
      getTail: () => this.tail,
      setTail: (nextTail: Promise<void>) => {
        this.tail = nextTail.then(
          () => undefined,
          () => undefined,
        );
      },
    };
  }
}
