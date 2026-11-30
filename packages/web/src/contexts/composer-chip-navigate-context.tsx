import { useCallback, useMemo, type ReactNode } from "react";

import { useConversationSplit } from "@/contexts/conversation-split-context";

import type { useDesktopRuntime } from "@/hooks/useDesktopRuntime";
import type { useWorkspaceToolsController } from "@/hooks/useWorkspaceToolsController";
import { resolveComposerChipNavigate } from "@/lib/composer-chip-navigation";
import {
  ComposerChipNavigateContext,
  type ComposerChipNavigateContextValue,
  type ComposerChipNavigateTarget,
} from "@spiritagent/ui/composer";
import { collectSplitLayoutLeaves, findLeafBySessionId } from "@/lib/conversation-split-layout";
import { isMarkdownPath } from "@/lib/file-picker-path";
import type { DesktopSnapshot } from "@/types";

// The context, shell, and target type live in @spiritagent/ui; re-exported here so existing
// desktop imports keep working.
export {
  ComposerChipNavigateContext,
  NavigableChipShell,
  useComposerChipNavigate,
  type ComposerChipNavigateContextValue,
  type ComposerChipNavigateTarget,
} from "@spiritagent/ui/composer";

type DesktopRuntime = ReturnType<typeof useDesktopRuntime>;
type WorkspaceTools = ReturnType<typeof useWorkspaceToolsController>;

export function ComposerChipNavigateProvider({
  runtime,
  snapshot,
  baseSnapshot,
  workspaceTools,
  paneId,
  paneSessionId,
  children,
}: {
  runtime: DesktopRuntime;
  snapshot: DesktopSnapshot | null;
  baseSnapshot?: DesktopSnapshot | null;
  workspaceTools: WorkspaceTools;
  paneId?: string;
  paneSessionId?: string;
  children: ReactNode;
}) {
  const split = useConversationSplit();

  const sourceSnapshot = baseSnapshot ?? snapshot;
  const activeSessionId = snapshot?.activeSession?.sessionId;
  const conversationMessages = snapshot?.conversation.messages;
  const skillsList = snapshot?.skillsList;
  const extensionSkills = snapshot?.extensionSkills;
  const workspaceRoot = snapshot?.workspaceRoot;
  const sourceActiveSessionId = sourceSnapshot?.activeSession?.sessionId;
  const sourceConversationMessages = sourceSnapshot?.conversation.messages;
  const sourcePaneSessions = sourceSnapshot?.paneSessions;
  const sourceSkillsList = sourceSnapshot?.skillsList;
  const sourceExtensionSkills = sourceSnapshot?.extensionSkills;
  const sourceWorkspaceRoot = sourceSnapshot?.workspaceRoot;

  const env = useMemo(() => {
    const loadedMessageIdsBySessionId = new Map<string, Set<number>>();
    const addMessages = (sessionId: string | undefined, messages: { id: number }[] | undefined) => {
      const key = sessionId ? sessionId : "";
      if (!key || !messages) {
        return;
      }
      const ids = loadedMessageIdsBySessionId.get(key) ?? new Set<number>();
      for (const message of messages) {
        ids.add(message.id);
      }
      loadedMessageIdsBySessionId.set(key, ids);
    };
    addMessages(activeSessionId, conversationMessages);
    addMessages(sourceActiveSessionId, sourceConversationMessages);
    for (const [sessionId, slice] of Object.entries(sourcePaneSessions ?? {})) {
      addMessages(sessionId, slice.conversation.messages);
    }
    addMessages(paneSessionId, conversationMessages);

    const knownSessionIds = new Set<string>();
    for (const session of runtime.sessions) {
      knownSessionIds.add(session.sessionId);
    }
    if (split.layout) {
      for (const leaf of collectSplitLayoutLeaves(split.layout)) {
        knownSessionIds.add(leaf.sessionId);
      }
    }
    for (const key of loadedMessageIdsBySessionId.keys()) {
      knownSessionIds.add(key);
    }

    return {
      tabs: workspaceTools.workspaceToolTabs,
      supportsBrowserTabs: workspaceTools.browserTabEnabled,

      sessions: runtime.sessions.map((session) => ({
        sessionId: session.sessionId,
        transcriptPath: session.transcriptPath,
      })),
      skills: [
        ...(skillsList ?? sourceSkillsList ?? []),
        ...(extensionSkills ?? sourceExtensionSkills ?? []),
      ].map((skill) => ({
        name: skill.name,
        path: skill.path,
      })),
      workspaceRoot: workspaceRoot ?? sourceWorkspaceRoot ?? "",
      loadedMessageIdsBySessionId,
      knownSessionIds,
    };
  }, [
    paneSessionId,
    activeSessionId,
    conversationMessages,
    skillsList,
    extensionSkills,
    workspaceRoot,
    sourceActiveSessionId,
    sourceConversationMessages,
    sourcePaneSessions,
    sourceSkillsList,
    sourceExtensionSkills,
    sourceWorkspaceRoot,
    runtime.sessions,
    split.layout,
    workspaceTools.browserTabEnabled,
    workspaceTools.workspaceToolTabs,
  ]);

  const isNavigable = useCallback(
    (target: ComposerChipNavigateTarget) => resolveComposerChipNavigate(target, env).navigable,
    [env],
  );

  const navigate = useCallback(
    (target: ComposerChipNavigateTarget) => {
      const decision = resolveComposerChipNavigate(target, env);
      if (!decision.navigable) {
        return;
      }
      const action = decision.action;
      switch (action.type) {
        case "focus-tab":
          workspaceTools.focusWorkspaceToolTab(action.tabId);
          return;
        case "reveal-workspace-path": {
          if (action.directory) {
            if (action.tabId) {
              workspaceTools.revealWorkspaceDirectoryOnTab(action.tabId, action.relativePath);
            } else {
              workspaceTools.revealWorkspaceDirectory(action.relativePath);
            }
            return;
          }
          const reveal = action.line ? { line: action.line } : undefined;
          const viewMode = isMarkdownPath(action.relativePath) && !reveal ? "preview" : "edit";
          if (action.tabId) {
            workspaceTools.openWorkspaceFileOnTab(action.tabId, action.relativePath, {
              viewMode,
              reveal,
            });
            return;
          }
          workspaceTools.openWorkspaceFile(action.relativePath, { viewMode, reveal });
          return;
        }
        case "open-external-file":
          workspaceTools.openEditorFile({
            scope: "external",
            absolutePath: action.absolutePath,
            viewMode: isMarkdownPath(action.absolutePath) ? "preview" : "edit",
          });
          return;
        case "open-plan":
          workspaceTools.openWorkspacePlan();
          return;
        case "open-git":
          workspaceTools.openGitTab(action.preferTabId);
          return;
        case "open-url":
          workspaceTools.openWorkspaceUrl(action.url, action.sourceTabId);
          return;
        case "open-session": {
          const leaf = split.layout
            ? findLeafBySessionId(split.layout, action.sessionId)
            : undefined;
          if (leaf) {
            split.focusPane(leaf.paneId, leaf.sessionId);
            return;
          }
          void runtime.openSession(action.sessionId);
          return;
        }
        case "scroll-quote": {
          const currentKey = paneSessionId ? paneSessionId : "";
          const targetKey = action.sessionId;
          const leaf = split.layout
            ? findLeafBySessionId(split.layout, action.sessionId)
            : undefined;
          if (currentKey && currentKey === targetKey) {
            split.requestQuoteScroll({
              sessionId: action.sessionId,
              messageId: action.messageId,
              behavior: "smooth",
            });
            return;
          }
          if (leaf) {
            split.focusPane(leaf.paneId, leaf.sessionId);
            split.requestQuoteScroll({
              sessionId: action.sessionId,
              messageId: action.messageId,
              behavior: "smooth",
            });
            return;
          }
          split.requestQuoteScroll({
            sessionId: action.sessionId,
            messageId: action.messageId,
            behavior: "auto",
          });
          if (action.origin === "side-chat" && paneId) {
            void split.openStoredSessionInSplitPane(paneId, action.sessionId, "horizontal", {
              asSideChat: true,
            });
            return;
          }
          void runtime.openSession(action.sessionId);
          return;
        }
        default: {
          const _exhaustive: never = action;
          return _exhaustive;
        }
      }
    },
    [env, paneId, paneSessionId, runtime, split, workspaceTools],
  );

  const value = useMemo<ComposerChipNavigateContextValue>(
    () => ({ isNavigable, navigate }),
    [isNavigable, navigate],
  );

  return (
    <ComposerChipNavigateContext.Provider value={value}>
      {children}
    </ComposerChipNavigateContext.Provider>
  );
}
