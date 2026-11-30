import type { RuntimeEvent } from "@spiritagent/agent-core";

export type RuntimePresentationPayload =
  | { kind: "runtime"; event: RuntimeEvent<unknown> }
  | { kind: "user"; text: string; explicitWorkspaceFiles?: unknown[]; clientTurnId?: string };

export type RuntimePresentationEntry = RuntimePresentationPayload & { sequence: number };

/** Runtime events a client has not yet acknowledged with a timeline, and the last sequence. */
export interface RuntimePresentationState {
  sequence: number;
  entries: RuntimePresentationEntry[];
}
