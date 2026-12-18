import {
  decodeModelRef,
  decodeOptionalClientHost,
  decodeWorkLocationKind,
  decodeWorkspaceBinding,
  optionalBoolean,
  optionalFiniteNumber,
  optionalObject,
  optionalString,
  requireBoolean,
  requireFiniteNumber,
  requireObject,
  requireString,
  requireStringArray,
} from "../payload-decoders.js";
import type { StaticApiRoute } from "./router.js";

export const sessionRoutes: readonly StaticApiRoute[] = [
  {
    method: "GET",
    path: "/api/dreams",
    handler: ({ runHostCommand }) => runHostCommand("listDreamsOverview"),
  },
  {
    method: "GET",
    path: "/api/sessions",
    handler: ({ runHostCommand }) => runHostCommand("listSessions"),
  },
  {
    method: "POST",
    path: "/api/reset",
    handler: ({ body, runHostCommand }) => {
      const obj = optionalObject(body);
      const clientHost = decodeOptionalClientHost(obj, "clientHost");
      return runHostCommand("resetSession", {
        activate: false,
        ...(clientHost !== undefined ? { clientHost } : {}),
      });
    },
  },
  {
    method: "POST",
    path: "/api/sessions/open",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const sessionId = requireString(obj, "sessionId", { nonEmpty: true });
      const clientHost = decodeOptionalClientHost(obj, "clientHost");
      return runHostCommand("openSession", {
        sessionId,
        // HTTP clients are remote viewers; never steal the desktop foreground session.
        activate: false,
        ...(clientHost !== undefined ? { clientHost } : {}),
      });
    },
  },
  {
    method: "POST",
    path: "/api/sessions/split/begin",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const paneId = requireString(obj, "paneId", { nonEmpty: true });
      const deferSnapshot = optionalBoolean(obj, "deferSnapshot");
      return runHostCommand("beginSplitPaneSession", {
        request: {
          paneId,
          ...(deferSnapshot !== undefined ? { deferSnapshot } : {}),
        },
      });
    },
  },
  {
    method: "POST",
    path: "/api/sessions/side-chat/begin",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const paneId = requireString(obj, "paneId", { nonEmpty: true });
      return runHostCommand("beginSideChatPaneSession", { request: { paneId } });
    },
  },
  {
    method: "POST",
    path: "/api/sessions/side-chat/fork",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const sourceSessionId = requireString(obj, "sourceSessionId", { nonEmpty: true });
      const targetPaneId = requireString(obj, "targetPaneId", { nonEmpty: true });
      const messageId = requireFiniteNumber(obj, "messageId");
      const listIndex = optionalFiniteNumber(obj, "listIndex");
      return runHostCommand("forkSessionIntoSideChat", {
        request: {
          sourceSessionId,
          targetPaneId,
          messageId,
          ...(listIndex !== undefined ? { listIndex } : {}),
        },
      });
    },
  },
  {
    method: "POST",
    path: "/api/sessions/split/visible",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const sessionIds = requireStringArray(obj, "sessionIds");
      return runHostCommand("setVisiblePaneSessions", { request: { sessionIds } });
    },
  },
  {
    method: "POST",
    path: "/api/sessions/split/sync",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const sessionIds = requireStringArray(obj, "sessionIds");
      const focusSessionId = optionalString(obj, "focusSessionId");
      return runHostCommand("syncSplitPaneSessions", {
        request: {
          sessionIds,
          ...(focusSessionId !== undefined ? { focusSessionId } : {}),
        },
      });
    },
  },
  {
    method: "POST",
    path: "/api/sessions/split/focus",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const sessionId = requireString(obj, "sessionId", { nonEmpty: true });
      return runHostCommand("focusPaneSession", { request: { sessionId } });
    },
  },
  {
    method: "POST",
    path: "/api/sessions/split/close",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const sessionId = requireString(obj, "sessionId", { nonEmpty: true });
      return runHostCommand("closeSplitPaneSession", { request: { sessionId } });
    },
  },
  {
    method: "POST",
    path: "/api/sessions/split/workspace",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const sessionId = requireString(obj, "sessionId", { nonEmpty: true });
      const workspaceRoot = optionalString(obj, "workspaceRoot");
      const workspaceBinding = decodeWorkspaceBinding(obj.workspaceBinding, "workspaceBinding");
      return runHostCommand("switchPaneWorkspace", {
        request: {
          sessionId,
          ...(workspaceRoot !== undefined ? { workspaceRoot } : {}),
          workspaceBinding,
        },
      });
    },
  },
  {
    method: "POST",
    path: "/api/sessions/split/model",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const sessionId = requireString(obj, "sessionId", { nonEmpty: true });
      const modelRef = decodeModelRef(obj.modelRef, "modelRef");
      return runHostCommand("switchPaneModel", {
        request: { sessionId, modelRef },
      });
    },
  },
  {
    method: "POST",
    path: "/api/sessions/split/pending-branch",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const sessionId = requireString(obj, "sessionId", { nonEmpty: true });
      const branch = requireString(obj, "branch");
      return runHostCommand("setPanePendingGitBranch", {
        request: { sessionId, branch },
      });
    },
  },
  {
    method: "POST",
    path: "/api/sessions/split/work-location",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const sessionId = requireString(obj, "sessionId", { nonEmpty: true });
      const workLocation = decodeWorkLocationKind(obj.workLocation, "workLocation");
      return runHostCommand("setPaneWorkLocation", {
        request: { sessionId, workLocation },
      });
    },
  },
  {
    method: "POST",
    path: "/api/sessions/split/checkout-branch",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const sessionId = requireString(obj, "sessionId", { nonEmpty: true });
      const branch = requireString(obj, "branch", { nonEmpty: true });
      const discardLocalChanges = optionalBoolean(obj, "discardLocalChanges");
      return runHostCommand("checkoutPaneGitBranch", {
        request: {
          sessionId,
          branch,
          ...(discardLocalChanges !== undefined ? { discardLocalChanges } : {}),
        },
      });
    },
  },
  {
    method: "POST",
    path: "/api/sessions/delete",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const sessionId = requireString(obj, "sessionId", { nonEmpty: true });
      return runHostCommand("deleteSession", { sessionId });
    },
  },
  {
    method: "POST",
    path: "/api/sessions/rename",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const sessionId = requireString(obj, "sessionId", { nonEmpty: true });
      const displayName = requireString(obj, "displayName");
      return runHostCommand("renameSession", { sessionId, displayName });
    },
  },
  {
    method: "POST",
    path: "/api/sessions/pin",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const sessionId = requireString(obj, "sessionId", { nonEmpty: true });
      const pinned = requireBoolean(obj, "pinned");
      return runHostCommand("setSessionPinned", { sessionId, pinned });
    },
  },
];
