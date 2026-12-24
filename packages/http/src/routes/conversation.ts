import {
  WORKSPACE_CAPABILITY_TRUST_DECISIONS,
  decodeApprovalDecision,
  decodeApprovalLevel,
  decodeAskQuestionsResult,
  decodeOptionalChipNavigateMeta,
  optionalFiniteNumber,
  optionalObject,
  optionalString,
  optionalStringArray,
  requireEnum,
  requireFiniteNumber,
  requireNullableString,
  requireObject,
  requireBoolean,
  requireString,
} from "../payload-decoders.js";
import type { StaticApiRoute } from "./router.js";

export const conversationRoutes: readonly StaticApiRoute[] = [
  {
    method: "POST",
    path: "/api/compact",
    handler: ({ body, runHostCommand }) => {
      const obj = optionalObject(body);
      const sessionId = obj ? optionalString(obj, "sessionId", { trim: true }) : undefined;
      return runHostCommand("compactHistory", sessionId ? { sessionId } : undefined);
    },
  },
  {
    method: "POST",
    path: "/api/submit",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const text = requireString(obj, "text");
      const sessionId = optionalString(obj, "sessionId", { trim: true });
      const localFilePaths = optionalStringArray(obj, "localFilePaths");
      const referencedWorkspaceFilePaths = optionalStringArray(obj, "referencedWorkspaceFilePaths");
      const skillChipAliases = optionalStringArray(obj, "skillChipAliases");
      const chipNavigateMeta = decodeOptionalChipNavigateMeta(obj, "chipNavigateMeta");
      return runHostCommand("submitUserTurn", {
        text,
        ...(sessionId ? { sessionId } : {}),
        ...(localFilePaths !== undefined ? { localFilePaths } : {}),
        ...(referencedWorkspaceFilePaths !== undefined ? { referencedWorkspaceFilePaths } : {}),
        ...(skillChipAliases !== undefined ? { skillChipAliases } : {}),
        ...chipNavigateMeta,
      });
    },
  },
  {
    method: "POST",
    path: "/api/approval",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      if (obj.decision !== undefined) {
        const requestId = optionalString(obj, "requestId");
        const decision = decodeApprovalDecision(obj.decision, "decision");
        const sessionId = optionalString(obj, "sessionId");
        return runHostCommand("replyPendingApproval", {
          request: {
            ...(requestId !== undefined ? { requestId } : {}),
            decision,
            ...(sessionId !== undefined ? { sessionId } : {}),
          },
        });
      }
      const approvalLevel = decodeApprovalLevel(obj.approvalLevel, "approvalLevel");
      const sessionId = optionalString(obj, "sessionId", { trim: true });
      return runHostCommand("setApprovalLevel", {
        approvalLevel,
        ...(sessionId ? { sessionId } : {}),
      });
    },
  },
  {
    method: "POST",
    path: "/api/workspace-capability-trust",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const decision = requireEnum(obj, "decision", WORKSPACE_CAPABILITY_TRUST_DECISIONS);
      return runHostCommand("replyWorkspaceCapabilityTrust", { request: { decision } });
    },
  },
  {
    method: "POST",
    path: "/api/rewind-submit",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const messageId = requireFiniteNumber(obj, "messageId");
      const text = requireString(obj, "text");
      const localFilePaths = optionalStringArray(obj, "localFilePaths");
      const chipNavigateMeta = decodeOptionalChipNavigateMeta(obj, "chipNavigateMeta");
      return runHostCommand("rewindAndSubmitMessage", {
        request: {
          messageId,
          text,
          ...(localFilePaths !== undefined ? { localFilePaths } : {}),
          ...chipNavigateMeta,
        },
      });
    },
  },
  {
    method: "POST",
    path: "/api/composer-prediction-interest",
    handler: async ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const consumerId = optionalString(obj, "consumerId", { trim: true });
      await runHostCommand("setComposerPredictionInterest", {
        request: {
          sessionId: requireString(obj, "sessionId", { nonEmpty: true }),
          active: requireBoolean(obj, "active"),
          ...(consumerId ? { consumerId } : {}),
        },
      });
      return { ok: true };
    },
  },
  {
    method: "POST",
    path: "/api/fork-session",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const messageId = optionalFiniteNumber(obj, "messageId");
      const listIndex = optionalFiniteNumber(obj, "listIndex");
      const sessionId = optionalString(obj, "sessionId", { trim: true });
      return runHostCommand("forkSession", {
        request: {
          ...(messageId !== undefined ? { messageId } : {}),
          ...(listIndex !== undefined ? { listIndex } : {}),
          ...(sessionId ? { sessionId } : {}),
        },
      });
    },
  },
  {
    method: "POST",
    path: "/api/queue/reorder",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const queueId = requireString(obj, "queueId", { nonEmpty: true });
      return runHostCommand("reorderQueuedUserTurn", { request: { queueId } });
    },
  },
  {
    method: "POST",
    path: "/api/queue/send-now",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const queueId = requireString(obj, "queueId", { nonEmpty: true });
      return runHostCommand("sendQueuedUserTurnNow", { request: { queueId } });
    },
  },
  {
    method: "POST",
    path: "/api/queue/remove",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const queueId = requireString(obj, "queueId", { nonEmpty: true });
      return runHostCommand("removeQueuedUserTurn", { request: { queueId } });
    },
  },
  {
    method: "POST",
    path: "/api/poll",
    handler: ({ body, runHostCommand }) => {
      const obj = optionalObject(body);
      const sessionId = optionalString(obj, "sessionId");
      return runHostCommand("poll", sessionId !== undefined ? { sessionId } : undefined);
    },
  },
  {
    method: "POST",
    path: "/api/subagent-viewer-target",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const parentToolCallId = requireNullableString(obj, "parentToolCallId");
      return runHostCommand("setSubagentViewerTarget", { parentToolCallId });
    },
  },
  {
    method: "POST",
    path: "/api/abort",
    handler: ({ body, runHostCommand }) => {
      const obj = optionalObject(body);
      const sessionId = optionalString(obj, "sessionId", { trim: true });
      return runHostCommand("abortConversation", sessionId ? { sessionId } : {});
    },
  },
  {
    method: "POST",
    path: "/api/abort-shell-command",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const toolCallId = requireString(obj, "toolCallId", { nonEmpty: true });
      return runHostCommand("abortShell", { toolCallId });
    },
  },
  {
    method: "POST",
    path: "/api/background",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const toolCallId = requireString(obj, "toolCallId", { nonEmpty: true });
      return runHostCommand("moveToBackground", { toolCallId });
    },
  },
  {
    method: "POST",
    path: "/api/continue",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const messageId = requireFiniteNumber(obj, "messageId");
      return runHostCommand("continueAssistantCompletion", { messageId });
    },
  },
  {
    method: "POST",
    path: "/api/questions",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const requestId = optionalString(obj, "requestId");
      const result = decodeAskQuestionsResult(obj.result, "result");
      const sessionId = optionalString(obj, "sessionId");
      return runHostCommand("replyPendingQuestions", {
        request: {
          ...(requestId !== undefined ? { requestId } : {}),
          result,
          ...(sessionId !== undefined ? { sessionId } : {}),
        },
      });
    },
  },
];
