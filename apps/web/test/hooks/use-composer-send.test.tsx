/** @vitest-environment jsdom */

import "../components/setup";

import { useMemo, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";
import type { TFunction } from "i18next";

import {
  composerAttachmentViewFromPath,
  emptySegments,
  type ComposerLocalFileAttachmentView,
  type RichSegment,
} from "@spiritagent/ui/composer";
import type { DesktopSnapshot, PendingToolApprovalSnapshot } from "@spiritagent/api/types";
import { useComposerController } from "@/hooks/useComposerController";
import { useComposerSend } from "@/hooks/composer/use-composer-send";
import type { DesktopRuntime } from "@/hooks/useDesktopRuntime";

const pendingApprovalFixture: PendingToolApprovalSnapshot = {
  requestId: "req-1",
  toolName: "shell",
  prompt: "Run rm -rf",
  shellCommand: "rm -rf /tmp/test",
};

function createRuntime(submitApproval: DesktopRuntime["submitApproval"]): DesktopRuntime {
  return {
    busyAction: null,
    submitApproval,
    sendMessage: vi.fn(async () => true),
    checkoutGitBranch: vi.fn(async () => ({ ok: true })),
    checkoutPaneGitBranch: vi.fn(async () => ({ ok: true })),
  } as unknown as DesktopRuntime;
}

function SendHarness({
  segments,
  localFileAttachments = [],
  pendingApproval = pendingApprovalFixture,
  isPaneIsolated = false,
  paneSessionId,
  submitApproval,
}: {
  segments: RichSegment[];
  localFileAttachments?: ComposerLocalFileAttachmentView[];
  pendingApproval?: PendingToolApprovalSnapshot | null;
  isPaneIsolated?: boolean;
  paneSessionId?: string;
  submitApproval: DesktopRuntime["submitApproval"];
}) {
  const runtime = createRuntime(submitApproval);
  const send = useComposerSend({
    runtime,
    snapshot: null,
    isEmptySession: false,
    isPaneIsolated,
    paneSessionId,
    pendingApproval: pendingApproval ?? undefined,
    composerLocalFileAttachments: localFileAttachments,
    getLiveComposerSegments: () => segments,
    resetComposerAfterSend: () => {},
    applyForkSlash: () => {},
  });

  return (
    <div data-testid="pane" onKeyDown={send.handlePaneKeyDown}>
      <textarea
        aria-label="Composer"
        onKeyDown={(event: ReactKeyboardEvent<HTMLTextAreaElement>) =>
          send.handleComposerKeyDown(event)
        }
      />
    </div>
  );
}

test.each([undefined, "pane-1"])(
  "blocks submit only for the switching composer (%s) without replaying the draft",
  async (paneSessionId) => {
    const runtime = createRuntime(vi.fn());
    runtime.primeWorkspaceFileReferenceIndex = async () => {};
    runtime.getWorkspaceFileReferenceIndex = async () => ({
      workspaceRoot: "/sibling",
      ready: true,
      files: [],
      truncated: false,
    });
    const snapshot = {
      runtimeReady: true,
      workspaceRoot: "/sibling",
      conversation: { messages: [], isBusy: false },
      config: { activeApiKeyConfigured: true },
      git: { isRepository: true, branch: "main", workLocation: "local" },
    } as unknown as DesktopSnapshot;
    const pending = {
      workspaceBinding: "project",
      workspaceRoot: "/sibling",
      selectedBranch: "topic",
      selectGit: vi.fn(),
    } as const;
    const { result, rerender } = renderHook(
      (pendingWorkspaceSwitches: DesktopRuntime["pendingWorkspaceSwitches"]) =>
        useComposerController({
          runtime: {
            ...runtime,
            pendingWorkspaceSwitches,
            composerSegments: [{ kind: "text", value: "Draft" }],
            composerLocalFileAttachments: [],
            summary: { ...runtime.summary, canSend: true },
          },
          snapshot,
          t: ((key: string) => key) as unknown as TFunction,
          isEmptySession: true,
          compactionDemoActive: false,
          longConversationListDemoActive: false,
          approvalPreviewDemoActive: false,
          toolCardPreviewDemoActive: false,
          subagentViewActive: false,
          pendingApproval: undefined,
          pendingQuestions: null,
          conversationInterruptible: false,
          handleNewThread: vi.fn(),
          paneSessionId,
        }),
      { initialProps: new Map([[paneSessionId, pending]]) },
    );
    if (paneSessionId) act(() => result.current.setComposerText("Draft"));
    expect(result.current.composerCanSend).toBe(false);
    act(() => result.current.submitComposerMessage());
    expect(runtime.sendMessage).not.toHaveBeenCalled();

    rerender(new Map([[paneSessionId ? undefined : "pane-2", pending]]));
    expect(result.current.composerCanSend).toBe(true);
    expect(result.current.composerText).toBe("Draft");
    expect(runtime.sendMessage).not.toHaveBeenCalled();
    await act(async () => result.current.submitComposerMessage());
    expect(runtime.sendMessage).toHaveBeenCalledExactlyOnceWith({
      text: "Draft",
      ...(paneSessionId ? { sessionId: paneSessionId } : {}),
    });
  },
);

describe("useComposerSend pending approval Enter shortcut", () => {
  test("approves pending tool call on Enter when composer draft is empty", () => {
    const submitApproval = vi.fn(async () => {});
    render(<SendHarness segments={emptySegments()} submitApproval={submitApproval} />);

    const textarea = screen.getByLabelText("Composer");
    const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    fireEvent(textarea, event);

    expect(event.defaultPrevented).toBe(true);
    expect(submitApproval).toHaveBeenCalledTimes(1);
    expect(submitApproval).toHaveBeenCalledWith({ kind: "allow" }, undefined, "req-1");
  });

  test("does not approve pending tool call when composer has typed draft text", () => {
    const submitApproval = vi.fn(async () => {});
    render(
      <SendHarness
        segments={[{ kind: "text", value: "Do NOT run this command!" }]}
        submitApproval={submitApproval}
      />,
    );

    const textarea = screen.getByLabelText("Composer");
    fireEvent.keyDown(textarea, { key: "Enter" });

    expect(submitApproval).not.toHaveBeenCalled();
  });

  test("does not approve when composer has local file attachments, inline chips, or skill chips", () => {
    const submitApproval = vi.fn(async () => {});
    const { rerender } = render(
      <SendHarness
        segments={emptySegments()}
        localFileAttachments={[composerAttachmentViewFromPath("/workspace/notes.txt")]}
        submitApproval={submitApproval}
      />,
    );

    fireEvent.keyDown(screen.getByLabelText("Composer"), { key: "Enter" });
    expect(submitApproval).not.toHaveBeenCalled();

    rerender(
      <SendHarness
        segments={[{ kind: "workspaceFile", path: "src/app.ts" }]}
        submitApproval={submitApproval}
      />,
    );
    fireEvent.keyDown(screen.getByLabelText("Composer"), { key: "Enter" });
    expect(submitApproval).not.toHaveBeenCalled();

    rerender(
      <SendHarness
        segments={[{ kind: "skill", alias: "/compact" }]}
        submitApproval={submitApproval}
      />,
    );
    fireEvent.keyDown(screen.getByLabelText("Composer"), { key: "Enter" });
    expect(submitApproval).not.toHaveBeenCalled();
  });

  test("still approves on Enter when composer contains only whitespace", () => {
    const submitApproval = vi.fn(async () => {});
    render(
      <SendHarness segments={[{ kind: "text", value: " " }]} submitApproval={submitApproval} />,
    );

    fireEvent.keyDown(screen.getByLabelText("Composer"), { key: "Enter" });

    expect(submitApproval).toHaveBeenCalledTimes(1);
    expect(submitApproval).toHaveBeenCalledWith({ kind: "allow" }, undefined, "req-1");
  });

  test("does not approve during IME composition (isComposing or keyCode 229)", () => {
    const submitApproval = vi.fn(async () => {});
    render(<SendHarness segments={emptySegments()} submitApproval={submitApproval} />);

    const textarea = screen.getByLabelText("Composer");
    fireEvent.keyDown(textarea, { key: "Enter", isComposing: true });
    fireEvent.keyDown(textarea, { key: "Enter", keyCode: 229 });

    expect(submitApproval).not.toHaveBeenCalled();
  });

  test("blocks approval synchronously after isolated split-pane draft update", async () => {
    const submitApproval = vi.fn(async () => {});
    const identityT = ((key: string) => key) as unknown as TFunction;

    const primeWorkspaceFileReferenceIndex = async () => {};
    const getWorkspaceFileReferenceIndex = async () => ({
      workspaceRoot: "/workspace",
      ready: true,
      files: [],
      truncated: false,
    });
    const listWorkspaceFiles = async () => ({
      workspaceRoot: "/workspace",
      files: [],
      truncated: false,
    });
    const workspaceFileSuggestions = async () => ({
      workspaceRoot: "/workspace",
      query: "",
      files: [],
      truncated: false,
    });

    function IsolatedPaneHarness() {
      const [segments, setSegments] = useState<RichSegment[]>(emptySegments());
      const runtime = useMemo(
        () =>
          ({
            settings: {
              activeModel: { providerId: "test-provider", name: "Model" },
              theme: "system",
              uiLocale: "en-US",
              approvalLevel: "default",
            },
            composerSegments: segments,
            setComposerSegments: setSegments,
            composerLocalFileAttachments: [],
            setComposerLocalFileAttachments: () => {},
            busyAction: null,
            submitApproval,
            summary: { canSend: true },
            primeWorkspaceFileReferenceIndex,
            getWorkspaceFileReferenceIndex,
            listWorkspaceFiles,
            workspaceFileSuggestions,
            skills: [],
            tasks: [],
            sessions: [],
            hostKind: "web",
          }) as unknown as DesktopRuntime,
        [segments],
      );

      const snapshot = useMemo(
        () =>
          ({
            activeSession: { sessionId: "pane-session-2" },
            workspaceRoot: "/workspace",
            conversation: {
              messages: [],
              isBusy: false,
              pendingToolApproval: pendingApprovalFixture,
            },
            config: {
              activeModel: { providerId: "test-provider", name: "Model" },
              activeApiKeyConfigured: true,
              models: [],
            },
            skills: [],
          }) as unknown as DesktopSnapshot,
        [],
      );

      const controller = useComposerController({
        runtime,
        snapshot,
        t: identityT,
        isEmptySession: false,
        compactionDemoActive: false,
        longConversationListDemoActive: false,
        approvalPreviewDemoActive: false,
        toolCardPreviewDemoActive: false,
        subagentViewActive: false,
        pendingApproval: pendingApprovalFixture,
        pendingQuestions: null,
        conversationInterruptible: false,
        handleNewThread: () => {},
        paneSessionId: "pane-session-2",
      });

      return (
        <div>
          <button
            type="button"
            onClick={() => {
              controller.setComposerSegments([{ kind: "text", value: "Wait" }]);
              const textarea = document.querySelector("textarea");
              if (textarea) {
                fireEvent.keyDown(textarea, { key: "Enter" });
              }
            }}
          >
            Type And Enter
          </button>
          <textarea aria-label="Pane Composer" onKeyDown={controller.handleComposerKeyDown} />
        </div>
      );
    }

    render(<IsolatedPaneHarness />);
    await act(async () => {
      await Promise.resolve();
      fireEvent.click(screen.getByText("Type And Enter"));
      await Promise.resolve();
    });

    expect(submitApproval).not.toHaveBeenCalled();
  });
});

describe("useComposerSend initial empty-session send transition", () => {
  test("holds initial-send state until send settles and clears composer before releasing", async () => {
    const events: string[] = [];
    const deferred = Promise.withResolvers<boolean>();
    const release = vi.fn(() => {
      events.push("release");
    });
    const runtime = {
      busyAction: "",
      sendMessage: vi.fn(() => {
        events.push("sendMessage");
        return deferred.promise;
      }),
      beginInitialSend: vi.fn((sessionId?: string) => {
        events.push(`begin:${sessionId ?? ""}`);
        return release;
      }),
      checkoutGitBranch: vi.fn(async () => ({ ok: true })),
      checkoutPaneGitBranch: vi.fn(async () => ({ ok: true })),
    } as unknown as DesktopRuntime;
    const resetComposerAfterSend = vi.fn(() => {
      events.push("reset");
    });

    const { result } = renderHook(() =>
      useComposerSend({
        runtime,
        snapshot: null,
        isEmptySession: true,
        isPaneIsolated: true,
        paneSessionId: "session-new",
        pendingApproval: undefined,
        composerLocalFileAttachments: [],
        getLiveComposerSegments: () => [{ kind: "text", value: "First turn" }],
        resetComposerAfterSend,
        applyForkSlash: () => {},
      }),
    );

    act(() => result.current.submitComposerMessage());
    expect(events).toEqual(["begin:session-new", "sendMessage"]);
    expect(resetComposerAfterSend).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();

    await act(async () => {
      deferred.resolve(true);
      await deferred.promise;
    });

    expect(events).toEqual(["begin:session-new", "sendMessage", "reset", "release"]);
  });

  test("releases initial-send hold without clearing draft when send fails", async () => {
    const deferred = Promise.withResolvers<boolean>();
    const release = vi.fn();
    const runtime = {
      busyAction: "",
      sendMessage: vi.fn(() => deferred.promise),
      beginInitialSend: vi.fn(() => release),
      checkoutGitBranch: vi.fn(async () => ({ ok: true })),
      checkoutPaneGitBranch: vi.fn(async () => ({ ok: true })),
    } as unknown as DesktopRuntime;
    const resetComposerAfterSend = vi.fn();

    const { result } = renderHook(() =>
      useComposerSend({
        runtime,
        snapshot: null,
        isEmptySession: true,
        isPaneIsolated: true,
        paneSessionId: "session-fail",
        pendingApproval: undefined,
        composerLocalFileAttachments: [],
        getLiveComposerSegments: () => [{ kind: "text", value: "Keep me" }],
        resetComposerAfterSend,
        applyForkSlash: () => {},
      }),
    );

    act(() => result.current.submitComposerMessage());
    await act(async () => {
      deferred.resolve(false);
      await deferred.promise;
    });

    expect(resetComposerAfterSend).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(1);
  });
});
