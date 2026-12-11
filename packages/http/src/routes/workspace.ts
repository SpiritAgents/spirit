import {
  decodeWebWindowId,
  decodeWorkspaceToolTabs,
  optionalBoolean,
  requireFiniteNumber,
  requireObject,
  requireString,
} from "../payload-decoders.js";
import type { StaticApiRoute } from "./router.js";

export const workspaceRoutes: readonly StaticApiRoute[] = [
  {
    method: "GET",
    path: "/api/workspace/tool-tabs",
    handler: ({ searchParams, runHostCommand }) =>
      runHostCommand("getWorkspaceToolTabs", {
        windowId: decodeWebWindowId(searchParams.get("windowId")),
      }),
  },
  {
    method: "POST",
    path: "/api/workspace/tool-tabs",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const windowId = decodeWebWindowId(obj.windowId);
      const expectedRevision = requireFiniteNumber(obj, "expectedRevision");
      const tabs = decodeWorkspaceToolTabs(obj.tabs, "tabs");
      const activeTabId = requireString(obj, "activeTabId");
      return runHostCommand("syncWorkspaceToolTabs", {
        windowId,
        expectedRevision,
        tabs,
        activeTabId,
      });
    },
  },
  {
    method: "POST",
    path: "/api/workspace/explorer",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const relativePath = requireString(obj, "relativePath");
      return runHostCommand("listWorkspaceExplorerChildren", { relativePath });
    },
  },
  {
    method: "POST",
    path: "/api/workspace/file-reference-suggestions",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const input = requireString(obj, "input");
      const cursorChars = requireFiniteNumber(obj, "cursorChars");
      return runHostCommand("listWorkspaceFileReferenceSuggestions", {
        request: { input, cursorChars },
      });
    },
  },
  {
    method: "POST",
    path: "/api/workspace/code-completion/request",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const relativePath = requireString(obj, "relativePath", { nonEmpty: true });
      const languageId = requireString(obj, "languageId");
      const documentText = requireString(obj, "documentText");
      const cursorLine = requireFiniteNumber(obj, "cursorLine");
      const cursorColumn = requireFiniteNumber(obj, "cursorColumn");
      return runHostCommand("requestCodeCompletion", {
        request: {
          relativePath,
          languageId,
          documentText,
          cursorLine,
          cursorColumn,
        },
      });
    },
  },
  {
    method: "POST",
    path: "/api/workspace/code-completion/abort",
    handler: ({ runHostCommand }) => runHostCommand("abortCodeCompletion"),
  },
  {
    method: "POST",
    path: "/api/workspace/code-completion/record-file-state",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const relativePath = requireString(obj, "relativePath", { nonEmpty: true });
      const baselineText = requireString(obj, "baselineText");
      const currentText = requireString(obj, "currentText");
      return runHostCommand("recordCodeCompletionFileState", {
        request: { relativePath, baselineText, currentText },
      });
    },
  },
  {
    method: "POST",
    path: "/api/workspace/file-reference-index/prime",
    handler: ({ runHostCommand }) => runHostCommand("primeWorkspaceFileReferenceIndex"),
  },
  {
    method: "POST",
    path: "/api/workspace/file-reference-index",
    handler: ({ runHostCommand }) => runHostCommand("getWorkspaceFileReferenceIndex"),
  },
  {
    method: "POST",
    path: "/api/workspace/file",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const relativePath = requireString(obj, "relativePath", { nonEmpty: true });
      const optional = optionalBoolean(obj, "optional");
      return runHostCommand("readWorkspaceTextFile", {
        relativePath,
        ...(optional !== undefined ? { optional } : {}),
      });
    },
  },
  {
    method: "POST",
    path: "/api/workspace/search",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const query = requireString(obj, "query");
      const caseSensitive = optionalBoolean(obj, "caseSensitive");
      const wholeWord = optionalBoolean(obj, "wholeWord");
      const isRegexp = optionalBoolean(obj, "isRegexp");
      return runHostCommand("searchWorkspaceContent", {
        request: {
          query,
          ...(caseSensitive !== undefined ? { caseSensitive } : {}),
          ...(wholeWord !== undefined ? { wholeWord } : {}),
          ...(isRegexp !== undefined ? { isRegexp } : {}),
        },
      });
    },
  },
  {
    method: "POST",
    path: "/api/workspace/file/write",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const relativePath = requireString(obj, "relativePath", { nonEmpty: true });
      const text = requireString(obj, "text");
      return runHostCommand("writeWorkspaceTextFile", {
        request: { relativePath, text },
      });
    },
  },
  {
    method: "POST",
    path: "/api/host/file",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const absolutePath = requireString(obj, "absolutePath", { nonEmpty: true });
      return runHostCommand("readHostTextFile", { absolutePath });
    },
  },
  {
    method: "POST",
    path: "/api/host/file/write",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const absolutePath = requireString(obj, "absolutePath", { nonEmpty: true });
      const text = requireString(obj, "text");
      return runHostCommand("writeHostTextFile", {
        request: { absolutePath, text },
      });
    },
  },
  {
    method: "POST",
    path: "/api/host/file/stat",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const absolutePath = requireString(obj, "absolutePath", { nonEmpty: true });
      return runHostCommand("statHostTextFile", { absolutePath });
    },
  },
  {
    method: "POST",
    path: "/api/host/file/classify-composer-route",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const absolutePath = requireString(obj, "absolutePath", { nonEmpty: true });
      return runHostCommand("classifyLocalFileComposerRoute", { absolutePath });
    },
  },
];
