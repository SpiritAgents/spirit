import type { DesktopDreamCollectorSnapshot } from "@spiritagent/api/types";
import { sameDreamCollectorSnapshot } from "@spiritagent/sessions/host/service-utils";

import {
  startDreamCollectorIfNeeded as startDreamCollectorIfNeededFromService,
  startDreamCollectorMonitorIfNeeded as startDreamCollectorMonitorIfNeededFromService,
  type DreamCollectorServiceContext,
} from "../dream-collector-service.js";
import { emptyDreamCollectorSnapshot } from "../dreams.js";
import type { WorkbenchServiceContext } from "./service-context.js";

export class DreamsController {
  private dreamCollectorStatusState: DesktopDreamCollectorSnapshot =
    emptyDreamCollectorSnapshot("disabled");
  private dreamCollectorRunning = false;
  private dreamCollectorLastTickUnixMs = 0;
  private dreamCollectorMonitorTimer: ReturnType<typeof setInterval> | undefined;

  constructor(private readonly ctx: WorkbenchServiceContext) {}

  dreamCollectorStatus(): DesktopDreamCollectorSnapshot {
    return this.dreamCollectorStatusState;
  }

  private dreamCollectorContext(): DreamCollectorServiceContext {
    return {
      state: () => this.ctx.state(),
      initialized: () => this.ctx.initialized(),
      runtimeBusy: () => this.ctx.isActiveRuntimeBusy(),
      running: () => this.dreamCollectorRunning,
      setRunning: (running) => {
        this.dreamCollectorRunning = running;
      },
      lastTickUnixMs: () => this.dreamCollectorLastTickUnixMs,
      setLastTickUnixMs: (value) => {
        this.dreamCollectorLastTickUnixMs = value;
      },
      status: () => this.dreamCollectorStatusState,
      setStatus: (next) => this.setDreamCollectorStatus(next),
      runSerialized: <T>(work: () => Promise<T>, label?: string) =>
        this.ctx.runSerialized(work, label),
      activeBundle: () => this.ctx.activeBundle(),
      refreshRuntime: () => this.ctx.runtime.refreshRuntime(),
      clearLastRuntimeError: () => {
        this.ctx.setLastRuntimeError("");
      },
    };
  }

  startDreamCollectorIfNeeded(): void {
    startDreamCollectorIfNeededFromService(this.dreamCollectorContext());
  }

  startDreamCollectorMonitorIfNeeded(): void {
    startDreamCollectorMonitorIfNeededFromService(
      this.dreamCollectorMonitorTimer,
      (timer) => {
        this.dreamCollectorMonitorTimer = timer;
      },
      this.dreamCollectorContext(),
    );
  }

  private setDreamCollectorStatus(next: DesktopDreamCollectorSnapshot): void {
    if (sameDreamCollectorSnapshot(this.dreamCollectorStatusState, next)) {
      return;
    }
    this.dreamCollectorStatusState = next;
    this.ctx.runtime.emitDreamUpdate();
  }

  shutdown(): void {
    clearInterval(this.dreamCollectorMonitorTimer);
  }
}
