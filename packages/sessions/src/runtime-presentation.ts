import type { RuntimeEvent } from "@spiritagent/agent-core";
import type { MessageSender } from "@spiritagent/api/types";

export type RuntimePresentationPayload =
  | { kind: "runtime"; event: RuntimeEvent<unknown> }
  | {
      kind: "user";
      text: string;
      sender?: MessageSender;
      /** A thread message delivered at a tool boundary, not the start of a new turn. */
      inTurn?: true;
      /** This journal contains the first turn of a fresh conversation. */
      startsConversation?: true;
      explicitWorkspaceFiles?: unknown[];
      clientTurnId?: string;
    };

export type RuntimePresentationEntry = RuntimePresentationPayload & { sequence: number };

/** Runtime events a client has not yet acknowledged with a timeline, and the last sequence. */
export interface RuntimePresentationState {
  sequence: number;
  entries: RuntimePresentationEntry[];
}
