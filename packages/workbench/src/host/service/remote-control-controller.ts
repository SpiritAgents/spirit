import type { WorkspaceCapabilityTrustDecision } from "@spiritagent/api/workspace-trust";
import { callDesktopRemoteControl } from "@spiritagent/sessions/host/remote-control-client";
import { loadConfig, spiritDataDir } from "@spiritagent/sessions/host/storage";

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

  async notifyDaemonWorkspaceMcpTrust(
    workspaceRoot: string,
    contentHash: string,
    decision: WorkspaceCapabilityTrustDecision,
  ): Promise<void> {
    await callDesktopRemoteControl(spiritDataDir(), "host.mcp", {
      workspaceRoot,
      action: "applyWorkspaceMcpTrust",
      params: {
        contentHash,
        decision,
      },
    }).catch(() => undefined);
  }
}
