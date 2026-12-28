import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { useConversationSplit } from "@/contexts/conversation-split-context";

import type { DesktopRuntime } from "@/hooks/useDesktopRuntime";
import type { useWorkspaceToolsController } from "@/hooks/useWorkspaceToolsController";
import {
  resolveComposerChipNavigate,
  type ComposerChipNavigateEnv,
  type ComposerChipNavigateSession,
  type ComposerChipNavigateSkill,
} from "@/lib/composer-chip-navigation";
import {
  ComposerChipNavigateContext,
  type ComposerChipNavigateContextValue,
  type ComposerChipNavigateTarget,
} from "@spiritagent/ui/composer";
import { collectSplitLayoutLeaves, findLeafBySessionId } from "@/lib/conversation-split-layout";
import { isMarkdownPath } from "@spiritagent/ui/rendering/file-picker-path";
import type { DesktopSnapshot, SessionListItem } from "@spiritagent/api/types";
import type { WorkspaceToolTab } from "@/lib/workspace-tool-tabs";

export { NavigableChipShell } from "@spiritagent/ui/composer";

type WorkspaceTools = ReturnType<typeof useWorkspaceToolsController>;
type SplitLayout = ReturnType<typeof useConversationSplit>["layout"];
type MessageIdList = readonly { id: number }[];
type MessageSourceEntry = { sessionId: string; messages: MessageIdList };
type CommittedMessageSource = {
  sessionId: string;
  messagesRef: MessageIdList;
  ids: number[];
};

type RawChipNavigateEnvInput = {
  tabs: readonly WorkspaceToolTab[];
  supportsBrowserTabs: boolean;
  runtimeSessions: readonly SessionListItem[];
  skillsList: readonly ComposerChipNavigateSkill[];
  extensionSkills: readonly ComposerChipNavigateSkill[];
  workspaceRoot: string;
  splitLayout: SplitLayout;
  messageSources: readonly MessageSourceEntry[];
};

function areMessageSourcesIdEqual(
  prevSources: readonly CommittedMessageSource[],
  nextSources: readonly MessageSourceEntry[],
): boolean {
  if (prevSources.length !== nextSources.length) {
    return false;
  }
  for (let i = 0; i < nextSources.length; i += 1) {
    const prev = prevSources[i]!;
    const next = nextSources[i]!;
    if (prev.sessionId !== next.sessionId) {
      return false;
    }
    if (prev.messagesRef === next.messages) {
      continue;
    }
    const prevIds = prev.ids;
    const nextMessages = next.messages;
    if (prevIds.length !== nextMessages.length) {
      return false;
    }
    for (let j = 0; j < nextMessages.length; j += 1) {
      if (prevIds[j] !== nextMessages[j]!.id) {
        return false;
      }
    }
  }
  return true;
}

function areLoadedMessageIdMapsEqual(
  prev: ReadonlyMap<string, ReadonlySet<number>>,
  next: ReadonlyMap<string, ReadonlySet<number>>,
): boolean {
  if (prev.size !== next.size) {
    return false;
  }
  for (const [sessionId, nextIds] of next) {
    const prevIds = prev.get(sessionId);
    if (!prevIds || prevIds.size !== nextIds.size) {
      return false;
    }
    for (const id of nextIds) {
      if (!prevIds.has(id)) {
        return false;
      }
    }
  }
  return true;
}

function areStringSetsEqual(prev: ReadonlySet<string>, next: ReadonlySet<string>): boolean {
  if (prev.size !== next.size) {
    return false;
  }
  for (const value of next) {
    if (!prev.has(value)) {
      return false;
    }
  }
  return true;
}

function areSessionsEqual(
  prev: readonly ComposerChipNavigateSession[],
  next: readonly SessionListItem[],
): boolean {
  if (prev.length !== next.length) {
    return false;
  }
  for (let i = 0; i < next.length; i += 1) {
    const a = prev[i]!;
    const b = next[i]!;
    if (
      a.sessionId !== b.sessionId ||
      a.transcriptPath !== b.transcriptPath ||
      a.title !== b.displayName
    ) {
      return false;
    }
  }
  return true;
}

function areSkillsEqual(
  prev: readonly ComposerChipNavigateSkill[],
  skillsList: readonly ComposerChipNavigateSkill[],
  extensionSkills: readonly ComposerChipNavigateSkill[],
): boolean {
  if (prev.length !== skillsList.length + extensionSkills.length) {
    return false;
  }
  let index = 0;
  for (let i = 0; i < skillsList.length; i += 1, index += 1) {
    const a = prev[index]!;
    const b = skillsList[i]!;
    if (a.name !== b.name || a.path !== b.path) {
      return false;
    }
  }
  for (let i = 0; i < extensionSkills.length; i += 1, index += 1) {
    const a = prev[index]!;
    const b = extensionSkills[i]!;
    if (a.name !== b.name || a.path !== b.path) {
      return false;
    }
  }
  return true;
}

type StabilizedEnvState = {
  env: ComposerChipNavigateEnv;
  sources: CommittedMessageSource[];
  splitLayout: SplitLayout;
  loadedMessageIdsBySessionId: ReadonlyMap<string, ReadonlySet<number>>;
  knownSessionIds: ReadonlySet<string>;
};

function createComposerChipNavigateEnvStabilizer() {
  let committed: StabilizedEnvState | null = null;

  return {
    stabilize(input: RawChipNavigateEnvInput): StabilizedEnvState {
      const prev = committed;

      let loadedMessageIdsBySessionId: ReadonlyMap<string, ReadonlySet<number>>;
      let nextSources: CommittedMessageSource[];
      if (prev && areMessageSourcesIdEqual(prev.sources, input.messageSources)) {
        loadedMessageIdsBySessionId = prev.loadedMessageIdsBySessionId;
        nextSources = prev.sources;
      } else {
        const nextMap = new Map<string, Set<number>>();
        nextSources = input.messageSources.map(({ sessionId, messages }) => {
          let ids = nextMap.get(sessionId);
          if (!ids) {
            ids = new Set<number>();
            nextMap.set(sessionId, ids);
          }
          const orderedIds = Array.from<number>({ length: messages.length });
          for (let i = 0; i < messages.length; i += 1) {
            const id = messages[i]!.id;
            orderedIds[i] = id;
            ids.add(id);
          }
          return { sessionId, messagesRef: messages, ids: orderedIds };
        });
        loadedMessageIdsBySessionId =
          prev && areLoadedMessageIdMapsEqual(prev.loadedMessageIdsBySessionId, nextMap)
            ? prev.loadedMessageIdsBySessionId
            : nextMap;
      }

      const sessions =
        prev && areSessionsEqual(prev.env.sessions, input.runtimeSessions)
          ? prev.env.sessions
          : input.runtimeSessions.map((session) => ({
              sessionId: session.sessionId,
              transcriptPath: session.transcriptPath,
              title: session.displayName,
            }));

      const skills =
        prev && areSkillsEqual(prev.env.skills, input.skillsList, input.extensionSkills)
          ? prev.env.skills
          : [...input.skillsList, ...input.extensionSkills].map((skill) => ({
              name: skill.name,
              path: skill.path,
            }));

      let knownSessionIds: ReadonlySet<string>;
      if (
        prev &&
        sessions === prev.env.sessions &&
        input.splitLayout === prev.splitLayout &&
        loadedMessageIdsBySessionId === prev.loadedMessageIdsBySessionId
      ) {
        knownSessionIds = prev.knownSessionIds;
      } else {
        const nextKnown = new Set<string>();
        for (const session of sessions) {
          nextKnown.add(session.sessionId);
        }
        if (input.splitLayout) {
          for (const leaf of collectSplitLayoutLeaves(input.splitLayout)) {
            nextKnown.add(leaf.sessionId);
          }
        }
        for (const key of loadedMessageIdsBySessionId.keys()) {
          nextKnown.add(key);
        }
        knownSessionIds =
          prev && areStringSetsEqual(prev.knownSessionIds, nextKnown)
            ? prev.knownSessionIds
            : nextKnown;
      }

      if (
        prev &&
        prev.env.tabs === input.tabs &&
        prev.env.supportsBrowserTabs === input.supportsBrowserTabs &&
        prev.env.sessions === sessions &&
        prev.env.skills === skills &&
        prev.env.workspaceRoot === input.workspaceRoot &&
        prev.loadedMessageIdsBySessionId === loadedMessageIdsBySessionId &&
        prev.knownSessionIds === knownSessionIds
      ) {
        return prev;
      }

      const env: ComposerChipNavigateEnv = {
        tabs: input.tabs,
        supportsBrowserTabs: input.supportsBrowserTabs,
        sessions,
        skills,
        workspaceRoot: input.workspaceRoot,
        loadedMessageIdsBySessionId,
        knownSessionIds,
      };
      return {
        env,
        sources: nextSources,
        splitLayout: input.splitLayout,
        loadedMessageIdsBySessionId,
        knownSessionIds,
      };
    },
    commit(next: StabilizedEnvState) {
      committed = next;
    },
  };
}

const EMPTY_SKILLS: readonly ComposerChipNavigateSkill[] = [];

function collectUniqueMessageSources(
  activeSessionId: string | undefined,
  conversationMessages: MessageIdList | undefined,
  sourceActiveSessionId: string | undefined,
  sourceConversationMessages: MessageIdList | undefined,
  sourcePaneSessions: DesktopSnapshot["paneSessions"] | undefined,
  paneSessionId: string | undefined,
): MessageSourceEntry[] {
  const sources: MessageSourceEntry[] = [];
  const pushSource = (sessionId: string | undefined, messages: MessageIdList | undefined) => {
    if (!sessionId || !messages) {
      return;
    }
    for (let i = 0; i < sources.length; i += 1) {
      const existing = sources[i]!;
      if (existing.sessionId === sessionId && existing.messages === messages) {
        return;
      }
    }
    sources.push({ sessionId, messages });
  };
  pushSource(activeSessionId, conversationMessages);
  pushSource(sourceActiveSessionId, sourceConversationMessages);
  if (sourcePaneSessions) {
    for (const [sessionId, slice] of Object.entries(sourcePaneSessions)) {
      pushSource(sessionId, slice.conversation.messages);
    }
  }
  pushSource(paneSessionId, conversationMessages);
  return sources;
}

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
  const skillsList = snapshot?.skillsList ?? sourceSnapshot?.skillsList ?? EMPTY_SKILLS;
  const extensionSkills =
    snapshot?.extensionSkills ?? sourceSnapshot?.extensionSkills ?? EMPTY_SKILLS;
  const workspaceRoot = snapshot?.workspaceRoot ?? sourceSnapshot?.workspaceRoot ?? "";
  const sourceActiveSessionId = sourceSnapshot?.activeSession?.sessionId;
  const sourceConversationMessages = sourceSnapshot?.conversation.messages;
  const sourcePaneSessions = sourceSnapshot?.paneSessions;

  const [envStabilizer] = useState(createComposerChipNavigateEnvStabilizer);
  const stabilizedEnvState = useMemo(
    () =>
      envStabilizer.stabilize({
        tabs: workspaceTools.workspaceToolTabs,
        supportsBrowserTabs: workspaceTools.browserTabEnabled,
        runtimeSessions: runtime.sessions,
        skillsList,
        extensionSkills,
        workspaceRoot,
        splitLayout: split.layout,
        messageSources: collectUniqueMessageSources(
          activeSessionId,
          conversationMessages,
          sourceActiveSessionId,
          sourceConversationMessages,
          sourcePaneSessions,
          paneSessionId,
        ),
      }),
    [
      envStabilizer,
      workspaceTools.workspaceToolTabs,
      workspaceTools.browserTabEnabled,
      runtime.sessions,
      skillsList,
      extensionSkills,
      workspaceRoot,
      split.layout,
      activeSessionId,
      conversationMessages,
      sourceActiveSessionId,
      sourceConversationMessages,
      sourcePaneSessions,
      paneSessionId,
    ],
  );
  useLayoutEffect(() => {
    envStabilizer.commit(stabilizedEnvState);
  }, [envStabilizer, stabilizedEnvState]);

  const env = stabilizedEnvState.env;

  const actionDepsRef = useRef({
    env,
    paneId,
    paneSessionId,
    runtime,
    split,
    workspaceTools,
  });
  useLayoutEffect(() => {
    actionDepsRef.current = {
      env,
      paneId,
      paneSessionId,
      runtime,
      split,
      workspaceTools,
    };
  }, [env, paneId, paneSessionId, runtime, split, workspaceTools]);

  // `env` is structurally shared across streaming deltas (rebuilt only when chip targets or
  // message IDs actually change), so `isNavigable` keeps consumers quiet during streaming while
  // still updating mounted chips when a tab, skill, session, or quoted message changes.
  const isNavigable = useCallback(
    (target: ComposerChipNavigateTarget) => resolveComposerChipNavigate(target, env).navigable,
    [env],
  );

  const threadTitle = useCallback(
    (sessionId: string) =>
      env.sessions.find((session) => session.sessionId === sessionId)?.title.trim() || undefined,
    [env],
  );

  // `navigate` is only invoked from click handlers after commit, so reading the latest refs keeps
  // its identity stable across wrapper object churn on `runtime`, `split`, and `workspaceTools`.
  const navigate = useCallback((target: ComposerChipNavigateTarget) => {
    const {
      env: currentEnv,
      paneId: currentPaneId,
      paneSessionId: currentPaneSessionId,
      runtime: currentRuntime,
      split: currentSplit,
      workspaceTools: currentWorkspaceTools,
    } = actionDepsRef.current;
    const decision = resolveComposerChipNavigate(target, currentEnv);
    if (!decision.navigable) {
      return;
    }
    const action = decision.action;
    switch (action.type) {
      case "focus-tab":
        currentWorkspaceTools.focusWorkspaceToolTab(action.tabId);
        return;
      case "reveal-workspace-path": {
        if (action.directory) {
          if (action.tabId) {
            currentWorkspaceTools.revealWorkspaceDirectoryOnTab(action.tabId, action.relativePath);
          } else {
            currentWorkspaceTools.revealWorkspaceDirectory(action.relativePath);
          }
          return;
        }
        const reveal = action.line ? { line: action.line } : undefined;
        const viewMode = isMarkdownPath(action.relativePath) && !reveal ? "preview" : "edit";
        if (action.tabId) {
          currentWorkspaceTools.openWorkspaceFileOnTab(action.tabId, action.relativePath, {
            viewMode,
            reveal,
          });
          return;
        }
        currentWorkspaceTools.openWorkspaceFile(action.relativePath, { viewMode, reveal });
        return;
      }
      case "open-external-file":
        currentWorkspaceTools.openEditorFile({
          scope: "external",
          absolutePath: action.absolutePath,
          viewMode: isMarkdownPath(action.absolutePath) ? "preview" : "edit",
        });
        return;
      case "open-git":
        currentWorkspaceTools.openGitTab(action.preferTabId);
        return;
      case "open-url":
        currentWorkspaceTools.openWorkspaceUrl(action.url, action.sourceTabId);
        return;
      case "open-session": {
        const leaf = currentSplit.layout
          ? findLeafBySessionId(currentSplit.layout, action.sessionId)
          : undefined;
        if (leaf) {
          currentSplit.focusPane(leaf.paneId, leaf.sessionId);
          return;
        }
        void currentRuntime.openSession(action.sessionId);
        return;
      }
      case "scroll-quote": {
        const currentKey = currentPaneSessionId ? currentPaneSessionId : "";
        const targetKey = action.sessionId;
        const leaf = currentSplit.layout
          ? findLeafBySessionId(currentSplit.layout, action.sessionId)
          : undefined;
        if (currentKey && currentKey === targetKey) {
          currentSplit.requestQuoteScroll({
            sessionId: action.sessionId,
            messageId: action.messageId,
            behavior: "smooth",
          });
          return;
        }
        if (leaf) {
          currentSplit.focusPane(leaf.paneId, leaf.sessionId);
          currentSplit.requestQuoteScroll({
            sessionId: action.sessionId,
            messageId: action.messageId,
            behavior: "smooth",
          });
          return;
        }
        currentSplit.requestQuoteScroll({
          sessionId: action.sessionId,
          messageId: action.messageId,
          behavior: "auto",
        });
        if (action.origin === "side-chat" && currentPaneId) {
          void currentSplit.openStoredSessionInSplitPane(
            currentPaneId,
            action.sessionId,
            "horizontal",
            {
              asSideChat: true,
            },
          );
          return;
        }
        void currentRuntime.openSession(action.sessionId);
        return;
      }
      default: {
        const _exhaustive: never = action;
        return _exhaustive;
      }
    }
  }, []);

  const value = useMemo<ComposerChipNavigateContextValue>(
    () => ({ isNavigable, navigate, threadTitle }),
    [isNavigable, navigate, threadTitle],
  );

  return (
    <ComposerChipNavigateContext.Provider value={value}>
      {children}
    </ComposerChipNavigateContext.Provider>
  );
}
