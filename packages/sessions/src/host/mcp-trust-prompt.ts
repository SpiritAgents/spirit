import { canonicalizeWorkspaceRoot } from "@spiritagent/config/workspace-trust";
import {
  type WorkspaceCapabilityTrustDecision,
  type WorkspaceCapabilityTrustRequest,
} from "@spiritagent/api/workspace-trust";
export {
  applyWorkspaceMcpTrustDecision,
  computeWorkspaceMcpContentHash,
  evaluateWorkspaceMcpTrustGate,
  readWorkspaceMcpRawText,
  syncWorkspaceMcpTrustAfterHostEdit,
} from "@spiritagent/mcp/trust";

export type WorkspaceMcpTrustPayload = NonNullable<WorkspaceCapabilityTrustRequest["mcp"]>;

interface McpTrustWaiter {
  workspaceRoot: string;
  contentHash: string;
  finish: () => void;
}

export interface WorkspaceMcpTrustPromptQueueOptions {
  getPending: () => WorkspaceCapabilityTrustRequest | undefined;
  setPending: (request: WorkspaceCapabilityTrustRequest) => void;
  isPromptShown: () => boolean;
  getTail: () => Promise<void>;
  setTail: (tail: Promise<void>) => void;
  emit: () => void;
  apply: (
    waiter: { workspaceRoot: string; contentHash: string },
    decision: WorkspaceCapabilityTrustDecision,
  ) => Promise<void>;
}

/**
 * Serializes workspace MCP trust prompts onto the host's shared capability-trust tail and
 * merges an MCP section into an unshown same-workspace hooks/tasks prompt so one reply
 * answers all pending capabilities for that workspace.
 */
export class WorkspaceMcpTrustPromptQueue {
  private waiter: McpTrustWaiter | undefined;

  constructor(private readonly options: WorkspaceMcpTrustPromptQueueOptions) {}

  request(payload: WorkspaceMcpTrustPayload, workspaceRoot: string): void {
    const canonical = canonicalizeWorkspaceRoot(workspaceRoot);
    const pending = this.options.getPending();
    if (
      pending !== undefined &&
      pending.workspaceRoot === canonical &&
      !this.options.isPromptShown()
    ) {
      if (this.mergeIntoPending(pending, payload, canonical)) {
        return;
      }
    }
    this.options.setTail(
      this.options
        .getTail()
        .catch(() => undefined)
        .then(() => this.open(payload, canonical)),
    );
  }

  async handleReply(
    decision: WorkspaceCapabilityTrustDecision,
    answered: WorkspaceCapabilityTrustRequest | undefined,
  ): Promise<boolean> {
    const waiter = this.waiter;
    if (waiter === undefined) {
      return false;
    }
    this.waiter = undefined;
    const covered =
      answered !== undefined &&
      answered.workspaceRoot === waiter.workspaceRoot &&
      answered.mcp?.contentHash === waiter.contentHash;
    try {
      if (covered) {
        await this.options.apply(waiter, decision);
      }
    } finally {
      waiter.finish();
    }
    return covered;
  }

  private open(payload: WorkspaceMcpTrustPayload, canonical: string): Promise<void> {
    return new Promise<void>((finish) => {
      this.options.setPending({
        workspaceRoot: canonical,
        contentHash: "",
        hashChanged: false,
        hooks: [],
        mcp: payload,
      });
      this.waiter = { workspaceRoot: canonical, contentHash: payload.contentHash, finish };
      this.options.emit();
    });
  }

  private mergeIntoPending(
    pending: WorkspaceCapabilityTrustRequest,
    payload: WorkspaceMcpTrustPayload,
    canonical: string,
  ): boolean {
    if (pending.mcp?.contentHash === payload.contentHash) {
      return true;
    }
    if (this.waiter !== undefined && pending.mcp?.contentHash === this.waiter.contentHash) {
      return false;
    }
    this.options.setPending({ ...pending, mcp: payload });
    this.waiter = { workspaceRoot: canonical, contentHash: payload.contentHash, finish: () => {} };
    this.options.emit();
    return true;
  }
}
