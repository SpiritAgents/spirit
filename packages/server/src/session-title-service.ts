import type { LlmMessage } from "@spiritagent/agent-core";
import { normalizeGeneratedSessionTitle } from "@spiritagent/sessions";

interface ScheduleSessionTitleInput {
  sessionId: string;
  previousHistory: readonly LlmMessage[];
  generate(signal: AbortSignal): Promise<string | undefined>;
  onGenerated(title: string): void;
}

/** A failed or cancelled title leaves the session's local seed untouched. */
export class SessionTitleService {
  private readonly controllers = new Map<string, AbortController>();
  private readonly tasks = new Set<Promise<void>>();

  constructor(private readonly warn: (message: string, detail: string) => void = console.warn) {}

  scheduleIfNeeded(input: ScheduleSessionTitleInput): void {
    if (input.previousHistory.some((message) => message.role === "user")) return;
    const { sessionId } = input;
    this.cancel(sessionId);
    const controller = new AbortController();
    this.controllers.set(sessionId, controller);

    const task = input
      .generate(controller.signal)
      .then((result) => {
        if (!result || controller.signal.aborted) return;
        const title = normalizeGeneratedSessionTitle(result, "");
        if (title) input.onGenerated(title);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        this.warn(
          "[session-title] generation failed:",
          error instanceof Error ? error.message : String(error),
        );
      })
      .finally(() => {
        if (this.controllers.get(sessionId) === controller) this.controllers.delete(sessionId);
        this.tasks.delete(task);
      });
    this.tasks.add(task);
  }

  cancel(sessionId: string): void {
    this.controllers.get(sessionId)?.abort();
    this.controllers.delete(sessionId);
  }

  async shutdown(): Promise<void> {
    for (const controller of this.controllers.values()) controller.abort();
    this.controllers.clear();
    await Promise.allSettled(this.tasks);
  }
}
