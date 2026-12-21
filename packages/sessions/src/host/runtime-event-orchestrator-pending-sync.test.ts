import assert from "node:assert/strict";
import { describe, test } from "vitest";

import i18n from "@spiritagent/i18n/host";
import type { RuntimePendingApproval, RuntimePendingQuestions } from "@spiritagent/agent-core";
import type { DesktopToolRequest } from "@spiritagent/api/commands";
import { DesktopMessageTimeline } from "./message-timeline.js";
import { DesktopRuntimeEventOrchestrator } from "./runtime-event-orchestrator.js";

describe("DesktopRuntimeEventOrchestrator.syncPendingToolStates memoization", () => {
  test("skips redundant timeline upserts while pending approval/questions stay unchanged and re-syncs on changes", () => {
    let nextId = 1;
    let timeline = new DesktopMessageTimeline({
      allocateMessageId: () => nextId++,
    });
    timeline.beginUserTurn("Edit app.ts");
    timeline.beginAssistantSegment("initial");

    let approval: RuntimePendingApproval<DesktopToolRequest> | undefined = {
      requestId: "req-1",
      toolCallId: "call-edit-1",
      toolName: "apply_patch",
      request: {
        name: "apply_patch",
        patch: "*** Begin Patch\n*** Update File: app.ts\n@@\n+const x = 1;\n*** End Patch",
      } as unknown as DesktopToolRequest,
      prompt: {
        kind: "tool",
        request: { kind: "apply_patch", patchChars: 64 } as never,
      },
    };
    let questions: RuntimePendingQuestions<DesktopToolRequest> | undefined;

    const orchestrator = new DesktopRuntimeEventOrchestrator({
      runtime: () =>
        ({
          isBusy: () => true,
          currentPendingApproval: () => approval,
          currentPendingQuestions: () => questions,
        }) as never,
      messageTimeline: () => timeline,
      clearCurrentTurnSkills: () => {},
      setLastRuntimeError: () => {},
      refreshArchiveFromRuntime: () => {},
      dispatchExtensionEvent: () => {},
    });

    const rev0 = timeline.revision();
    orchestrator.syncPendingToolStates();
    const revAfterFirstSync = timeline.revision();
    assert.equal(revAfterFirstSync, rev0 + 1);
    assert.equal(timeline.toolPhase("call-edit-1"), "pending-approval");

    // Repeated 40Hz ticks with unchanged approval reference must not bump timeline revision.
    for (let i = 0; i < 10; i += 1) {
      orchestrator.syncPendingToolStates();
    }
    assert.equal(timeline.revision(), revAfterFirstSync);

    // If an event overwrites the row phase away from pending-approval, syncPendingToolStates restores it.
    timeline.upsertToolMessage("call-edit-1", {
      toolCallId: "call-edit-1",
      toolName: "apply_patch",
      phase: "running",
      headline: "Running",
      detailLines: [],
    });
    const revAfterOverwrite = timeline.revision();
    orchestrator.syncPendingToolStates();
    assert.equal(timeline.toolPhase("call-edit-1"), "pending-approval");
    assert.equal(timeline.revision(), revAfterOverwrite + 1);

    // Replacing approval with a new object re-syncs once, then settles.
    approval = {
      ...approval,
      requestId: "req-2",
      toolCallId: "call-edit-2",
    };
    const revBeforeNewApproval = timeline.revision();
    orchestrator.syncPendingToolStates();
    assert.equal(timeline.toolPhase("call-edit-2"), "pending-approval");
    assert.equal(timeline.revision(), revBeforeNewApproval + 1);
    orchestrator.syncPendingToolStates();
    assert.equal(timeline.revision(), revBeforeNewApproval + 1);

    // Pending questions also memoize and re-sync on change.
    approval = undefined;
    questions = {
      requestId: "q-1",
      toolCallId: "call-q-1",
      toolName: "ask_questions",
      request: { name: "ask_questions", questions: [] } as unknown as DesktopToolRequest,
      questions: { title: "Pick an option", questions: [] },
    };
    const revBeforeQ = timeline.revision();
    orchestrator.syncPendingToolStates();
    assert.equal(timeline.toolPhase("call-q-1"), "pending-approval");
    assert.equal(timeline.revision(), revBeforeQ + 1);
    orchestrator.syncPendingToolStates();
    assert.equal(timeline.revision(), revBeforeQ + 1);

    // Replacing the timeline instance forces re-sync onto the new timeline.
    timeline = new DesktopMessageTimeline({ allocateMessageId: () => nextId++ });
    timeline.beginUserTurn("Fresh timeline");
    orchestrator.syncPendingToolStates();
    assert.equal(timeline.toolPhase("call-q-1"), "pending-approval");
  });

  test("re-syncs pending approval and questions when i18n.language changes", async () => {
    let nextId = 1;
    const timeline = new DesktopMessageTimeline({
      allocateMessageId: () => nextId++,
    });
    timeline.beginUserTurn("Run command");
    timeline.beginAssistantSegment("initial");

    const questions: RuntimePendingQuestions<DesktopToolRequest> = {
      requestId: "q-lang",
      toolCallId: "call-q-lang",
      toolName: "ask_questions",
      request: { name: "ask_questions", questions: [] } as unknown as DesktopToolRequest,
      questions: { title: "Pick an option", questions: [] },
    };

    const orchestrator = new DesktopRuntimeEventOrchestrator({
      runtime: () =>
        ({
          isBusy: () => true,
          currentPendingApproval: () => undefined,
          currentPendingQuestions: () => questions,
        }) as never,
      messageTimeline: () => timeline,
      clearCurrentTurnSkills: () => {},
      setLastRuntimeError: () => {},
      refreshArchiveFromRuntime: () => {},
      dispatchExtensionEvent: () => {},
    });

    const originalLanguage = i18n.language;
    try {
      await i18n.changeLanguage("en-US");
      orchestrator.syncPendingToolStates();
      const revEn = timeline.revision();
      const headlineEn = timeline.findToolSnapshot("call-q-lang")?.headline;

      orchestrator.syncPendingToolStates();
      assert.equal(timeline.revision(), revEn);

      await i18n.changeLanguage("zh-Hans-CN");
      orchestrator.syncPendingToolStates();
      assert.equal(timeline.revision(), revEn + 1);
      assert.notEqual(timeline.findToolSnapshot("call-q-lang")?.headline, headlineEn);
    } finally {
      await i18n.changeLanguage(originalLanguage);
    }
  });
});
