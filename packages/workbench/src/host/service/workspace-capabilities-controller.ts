import type {
  AddMcpServerRequest,
  CreateRuleRequest,
  CreateSkillRequest,
  DeleteHookEntryRequest,
  DeleteMcpServerRequest,
  DeleteRuleRequest,
  DeleteSkillRequest,
  DesktopMcpServerInspection,
  DesktopSnapshot,
  SaveHookEntryRequest,
} from "@spiritagent/api/types";
import {
  addMcpServerCommand,
  createRuleCommand,
  createSkillCommand,
  deleteHookEntryCommand,
  deleteMcpServerCommand,
  deleteRuleCommand,
  deleteSkillCommand,
  inspectMcpServerCommand,
  saveHookEntryCommand,
} from "@spiritagent/sessions/host/host-extension-commands";
import {
  readWorkspaceMcpRawText,
  refreshMcpServices,
  syncWorkspaceMcpTrustAfterHostEdit,
} from "@spiritagent/sessions/host/service-mcp";
import { spiritDataDir } from "@spiritagent/sessions/host/storage";

import type { WorkbenchServiceContext } from "./service-context.js";
import { scopeToSession } from "./session-scope.js";

/** Edits the rules, skills, MCP servers and hooks of the user or of a session's workspace. */
export class WorkspaceCapabilitiesController {
  constructor(private readonly ctx: WorkbenchServiceContext) {}

  /** The same commands for one loaded session, whatever is in the foreground. */
  forSession(sessionId: string | undefined): WorkspaceCapabilitiesController {
    const ctx = scopeToSession(this.ctx, sessionId);
    return ctx === this.ctx ? this : new WorkspaceCapabilitiesController(ctx);
  }

  async createSkill(request: CreateSkillRequest): Promise<DesktopSnapshot> {
    return createSkillCommand(this.ctx.extensions.extensionCommandContext(this.ctx), request);
  }

  async deleteSkill(request: DeleteSkillRequest): Promise<DesktopSnapshot> {
    return deleteSkillCommand(this.ctx.extensions.extensionCommandContext(this.ctx), request);
  }

  async createRule(request: CreateRuleRequest): Promise<DesktopSnapshot> {
    return createRuleCommand(this.ctx.extensions.extensionCommandContext(this.ctx), request);
  }

  async deleteRule(request: DeleteRuleRequest): Promise<DesktopSnapshot> {
    return deleteRuleCommand(this.ctx.extensions.extensionCommandContext(this.ctx), request);
  }

  async addMcpServer(request: AddMcpServerRequest): Promise<DesktopSnapshot> {
    return addMcpServerCommand(this.ctx.extensions.extensionCommandContext(this.ctx), request);
  }

  async deleteMcpServer(request: DeleteMcpServerRequest): Promise<DesktopSnapshot> {
    const workspaceRoot = this.ctx.state()?.workspaceRoot;
    const beforeRawText =
      request.scope === "workspace" && workspaceRoot
        ? readWorkspaceMcpRawText(workspaceRoot)
        : undefined;
    const snapshot = await deleteMcpServerCommand(
      this.ctx.extensions.extensionCommandContext(this.ctx),
      request,
    );
    if (request.scope === "workspace" && workspaceRoot) {
      const preserved = await syncWorkspaceMcpTrustAfterHostEdit({
        spiritDataDir: spiritDataDir(),
        workspaceRoot,
        beforeRawText,
        afterRawText: readWorkspaceMcpRawText(workspaceRoot),
      });
      if (preserved) {
        await refreshMcpServices(this.ctx.extensions.mcpServiceMap().values());
      }
      return this.ctx.runtime.buildSnapshot();
    }
    return snapshot;
  }

  async saveHookEntry(request: SaveHookEntryRequest): Promise<DesktopSnapshot> {
    return saveHookEntryCommand(this.ctx.extensions.extensionCommandContext(this.ctx), request);
  }

  async deleteHookEntry(request: DeleteHookEntryRequest): Promise<DesktopSnapshot> {
    return deleteHookEntryCommand(this.ctx.extensions.extensionCommandContext(this.ctx), request);
  }

  async inspectMcpServer(name: string): Promise<DesktopMcpServerInspection> {
    return inspectMcpServerCommand(this.ctx.extensions.extensionCommandContext(this.ctx), name);
  }
}
