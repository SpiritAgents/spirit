import { loadConfig } from "@spiritagent/sessions/host/storage";

import type { WorkbenchServiceContext } from "./service-context.js";

export class RemoteControlController {
  constructor(private readonly ctx: WorkbenchServiceContext) {}

  async refreshRemoteControlConfig(): Promise<void> {
    if (!this.ctx.state()) {
      return;
    }
    const config = await loadConfig();
    const state = this.ctx.requireState();
    state.config.webHost = config.webHost;
    this.ctx.runtime.emitLiveSnapshotUpdate();
  }
}
