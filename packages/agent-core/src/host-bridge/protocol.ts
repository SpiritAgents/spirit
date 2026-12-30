import type { JsonValue } from "../ports.js";
import type {
  PendingAssistantAux,
  PendingMcpResource,
  RuntimePendingApproval,
  RuntimePendingQuestions,
  RuntimeSubagentSessionSummary,
} from "../runtime.js";

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id: number;
  method: string;
  params?: unknown;
}

export interface JsonRpcNotification {
  jsonrpc: "2.0";
  method: string;
  params?: unknown;
}

export interface JsonRpcSuccessResponse {
  jsonrpc: "2.0";
  id: number;
  result: unknown;
}

export interface JsonRpcErrorResponse {
  jsonrpc: "2.0";
  id: number;
  error: {
    code: number;
    message: string;
    data?: JsonValue;
  };
}

export type JsonRpcMessage =
  | JsonRpcRequest
  | JsonRpcNotification
  | JsonRpcSuccessResponse
  | JsonRpcErrorResponse;

export type BridgeApprovalLevel = "default" | "bypass-approval";

export interface BridgeRuntimeSnapshot<ToolRequest = JsonValue> {
  /** The timeline sequence distinguishes calls whose provider IDs repeat across turns. */
  processGroupTitles?: {
    sequence: number;
    firstCallId: string;
    throughCallId: string;
    title: string;
  }[];
  /** A model selected by an incoming message takes precedence over a viewer's stale config. */
  threadModel?: {
    providerId: string;
    name: string;
    options?: import("@spiritagent/provider").ModelKnobSelection;
  };
  pendingUserTurn?: string;
  pendingImagePaths: string[];
  pendingMcpResources: PendingMcpResource[];
  pendingAuxState?: PendingAssistantAux;
  hasPendingApproval: boolean;
  hasPendingManualApproval: boolean;
  hasPendingQuestions: boolean;
  currentPendingApproval?: RuntimePendingApproval<ToolRequest>;
  currentPendingQuestions?: RuntimePendingQuestions<ToolRequest>;
  childSessions: RuntimeSubagentSessionSummary[];
  isBusy: boolean;
  approvalLevel: BridgeApprovalLevel;
  backgroundToolStatus?: string;
  backgroundTasks?: import("../background-tasks.js").BackgroundTaskRecord[];
  backgroundTaskNotifications?: import("../background-tasks.js").BackgroundTaskNotification[];
}
