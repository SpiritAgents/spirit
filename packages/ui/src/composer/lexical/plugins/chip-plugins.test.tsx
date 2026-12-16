/** @vitest-environment jsdom */

import { act, StrictMode, type MutableRefObject, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { LexicalComposer } from "@lexical/react/LexicalComposer";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import type { LexicalEditor } from "lexical";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { DesktopAgentMode } from "../../agent-mode.js";
import { hasAgentModeSegment } from "../../composer-agent-mode-segments.js";
import { hasLoopSegment } from "../../composer-loop-segments.js";
import type { RichSegment } from "../../composer-segment-model.js";
import { editorStateToRichSegments } from "../bridge/editor-to-rich-segments.js";
import { COMPOSER_LEXICAL_NODES } from "../composer-lexical-config.js";
import { AgentModeChipPlugin } from "./agent-mode-chip-plugin.js";
import { LoopChipPlugin } from "./loop-chip-plugin.js";

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

function EditorCapture({ onEditor }: { onEditor: (editor: LexicalEditor) => void }) {
  const [editor] = useLexicalComposerContext();
  onEditor(editor);
  return null;
}

function makeInitialConfig() {
  return {
    namespace: "chip-plugin-test",
    nodes: COMPOSER_LEXICAL_NODES,
    onError: (err: Error) => {
      throw err;
    },
  };
}

describe("AgentModeChipPlugin and LoopChipPlugin microtask lifecycle", () => {
  let host: HTMLDivElement | null = null;
  let root: Root | null = null;

  afterEach(() => {
    vi.restoreAllMocks();
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    host?.remove();
    host = null;
  });

  function createControlledMicrotaskQueue() {
    const queue: Array<() => void> = [];
    const spy = vi.spyOn(globalThis, "queueMicrotask").mockImplementation((cb) => {
      queue.push(cb);
    });
    return {
      queue,
      flush() {
        while (queue.length > 0) {
          const next = queue.shift()!;
          next();
        }
      },
      restore() {
        spy.mockRestore();
      },
    };
  }

  function renderTree(element: ReactElement): void {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root?.render(element);
    });
  }

  it("cancels queued AgentModeChipPlugin microtasks on unmount and on rapid mode toggle", () => {
    const microtasks = createControlledMicrotaskQueue();
    let capturedEditor: LexicalEditor | null = null;
    const segmentsRef: MutableRefObject<RichSegment[]> = { current: [] };
    const skipEditorSyncRef: MutableRefObject<boolean> = { current: false };
    const onSegmentsNormalized = vi.fn();
    const onAgentModeChipDismissChange = vi.fn();
    const onAgentModeChange = vi.fn();

    const buildTree = (agentMode: DesktopAgentMode, dismissed = false) => (
      <LexicalComposer initialConfig={makeInitialConfig()}>
        <EditorCapture
          onEditor={(ed) => {
            capturedEditor = ed;
          }}
        />
        <AgentModeChipPlugin
          agentMode={agentMode}
          agentModeChipDismissed={dismissed}
          segmentsRef={segmentsRef}
          skipEditorSyncRef={skipEditorSyncRef}
          onSegmentsNormalized={onSegmentsNormalized}
          onAgentModeChipDismissChange={onAgentModeChipDismissChange}
          onAgentModeChange={onAgentModeChange}
        />
      </LexicalComposer>
    );

    renderTree(buildTree("agent"));
    expect(capturedEditor).not.toBeNull();

    // Rapid toggle agent -> plan -> agent before the microtask executes.
    act(() => {
      root?.render(buildTree("plan"));
    });
    expect(microtasks.queue.length).toBe(1);

    act(() => {
      root?.render(buildTree("agent"));
    });
    microtasks.flush();

    expect(hasAgentModeSegment(editorStateToRichSegments(capturedEditor!))).toBe(false);
    expect(onSegmentsNormalized).not.toHaveBeenCalled();
    expect(onAgentModeChipDismissChange).not.toHaveBeenCalled();
    expect(onAgentModeChange).not.toHaveBeenCalled();

    // Toggle to plan, then unmount before the queued microtask flushes.
    act(() => {
      root?.render(buildTree("plan"));
    });
    expect(microtasks.queue.length).toBe(1);

    act(() => {
      root?.unmount();
    });
    root = null;
    microtasks.flush();

    expect(hasAgentModeSegment(editorStateToRichSegments(capturedEditor!))).toBe(false);
    expect(onSegmentsNormalized).not.toHaveBeenCalled();
    expect(onAgentModeChipDismissChange).not.toHaveBeenCalled();
    microtasks.restore();
  });

  it("cancels queued AgentModeChipPlugin pin microtask when dismissed and runs only one write on mode switch", () => {
    const microtasks = createControlledMicrotaskQueue();
    let capturedEditor: LexicalEditor | null = null;
    const segmentsRef: MutableRefObject<RichSegment[]> = { current: [] };
    const skipEditorSyncRef: MutableRefObject<boolean> = { current: false };
    const onSegmentsNormalized = vi.fn((next: RichSegment[]) => {
      segmentsRef.current = next;
    });
    const onAgentModeChipDismissChange = vi.fn();

    const buildTree = (agentMode: DesktopAgentMode, dismissed: boolean, cbVersion = 0) => (
      <StrictMode>
        <LexicalComposer initialConfig={makeInitialConfig()}>
          <EditorCapture
            onEditor={(ed) => {
              capturedEditor = ed;
            }}
          />
          <AgentModeChipPlugin
            agentMode={agentMode}
            agentModeChipDismissed={dismissed}
            segmentsRef={segmentsRef}
            skipEditorSyncRef={skipEditorSyncRef}
            onSegmentsNormalized={(next) => {
              void cbVersion;
              onSegmentsNormalized(next);
            }}
            onAgentModeChipDismissChange={(d) => {
              void cbVersion;
              onAgentModeChipDismissChange(d);
            }}
          />
        </LexicalComposer>
      </StrictMode>
    );

    // Mount in plan mode (undismissed) -> StrictMode double-mounts; then dismiss before flush.
    renderTree(buildTree("plan", false, 1));
    expect(microtasks.queue.length).toBeGreaterThanOrEqual(1);

    act(() => {
      root?.render(buildTree("plan", true, 1));
    });
    microtasks.flush();

    expect(hasAgentModeSegment(editorStateToRichSegments(capturedEditor!))).toBe(false);
    expect(onSegmentsNormalized).not.toHaveBeenCalled();

    // Switch from agent -> plan (undismissed) schedules a single microtask, not two.
    act(() => {
      root?.render(buildTree("agent", false, 1));
    });
    microtasks.flush();
    act(() => {
      root?.render(buildTree("plan", false, 1));
    });
    expect(microtasks.queue.length).toBe(1);
    microtasks.flush();

    expect(hasAgentModeSegment(editorStateToRichSegments(capturedEditor!))).toBe(true);
    expect(onSegmentsNormalized).toHaveBeenCalledTimes(1);
    expect(onAgentModeChipDismissChange).toHaveBeenCalledTimes(1);
    expect(onAgentModeChipDismissChange).toHaveBeenCalledWith(false);

    // Changing callback references alone must not reschedule microtasks or re-invoke callbacks.
    act(() => {
      root?.render(buildTree("plan", false, 2));
    });
    expect(microtasks.queue.length).toBe(0);
    expect(onSegmentsNormalized).toHaveBeenCalledTimes(1);
    microtasks.restore();
  });

  it("resets skipEditorSyncRef when AgentModeChipPlugin editor update throws", () => {
    const microtasks = createControlledMicrotaskQueue();
    let capturedEditor: LexicalEditor | null = null;
    const segmentsRef: MutableRefObject<RichSegment[]> = { current: [] };
    const skipEditorSyncRef: MutableRefObject<boolean> = { current: false };

    renderTree(
      <LexicalComposer initialConfig={makeInitialConfig()}>
        <EditorCapture
          onEditor={(ed) => {
            capturedEditor = ed;
          }}
        />
        <AgentModeChipPlugin
          agentMode="plan"
          agentModeChipDismissed={false}
          segmentsRef={segmentsRef}
          skipEditorSyncRef={skipEditorSyncRef}
          onSegmentsNormalized={() => {}}
        />
      </LexicalComposer>,
    );

    vi.spyOn(capturedEditor!, "update").mockImplementationOnce(() => {
      throw new Error("simulated editor write failure");
    });

    expect(() => microtasks.flush()).toThrow("simulated editor write failure");
    expect(skipEditorSyncRef.current).toBe(false);
    microtasks.restore();
  });

  it("handles StrictMode initial loopEnabled=true, rapid toggles, unmount cancellation, and error cleanup in LoopChipPlugin", () => {
    const microtasks = createControlledMicrotaskQueue();
    let capturedEditor: LexicalEditor | null = null;
    const skipEditorSyncRef: MutableRefObject<boolean> = { current: false };
    const onSegmentsNormalized = vi.fn();
    const onLoopEnabledChange = vi.fn();

    const buildTree = (
      loopEnabled: boolean,
      agentMode: DesktopAgentMode = "agent",
      cbVersion = 0,
    ) => (
      <StrictMode>
        <LexicalComposer initialConfig={makeInitialConfig()}>
          <EditorCapture
            onEditor={(ed) => {
              capturedEditor = ed;
            }}
          />
          <LoopChipPlugin
            loopEnabled={loopEnabled}
            agentMode={agentMode}
            agentModeChipDismissed={false}
            skipEditorSyncRef={skipEditorSyncRef}
            onSegmentsNormalized={(next) => {
              void cbVersion;
              onSegmentsNormalized(next);
            }}
            onLoopEnabledChange={(enabled) => {
              void cbVersion;
              onLoopEnabledChange(enabled);
            }}
          />
        </LexicalComposer>
      </StrictMode>
    );

    // StrictMode mounts twice: first queued microtask is cancelled, second inserts the loop chip once.
    renderTree(buildTree(true));
    expect(microtasks.queue.length).toBe(2);
    microtasks.flush();

    expect(hasLoopSegment(editorStateToRichSegments(capturedEditor!))).toBe(true);
    expect(onSegmentsNormalized).toHaveBeenCalledTimes(1);

    // Changing unrelated agentMode or callback references must not re-trigger the effect.
    act(() => {
      root?.render(buildTree(true, "plan", 2));
    });
    expect(microtasks.queue.length).toBe(0);

    // Rapid toggle true -> false -> true before flush keeps the loop chip without firing onLoopEnabledChange(false).
    act(() => {
      root?.render(buildTree(false, "agent", 2));
    });
    expect(microtasks.queue.length).toBe(1);
    act(() => {
      root?.render(buildTree(true, "agent", 2));
    });
    microtasks.flush();

    expect(hasLoopSegment(editorStateToRichSegments(capturedEditor!))).toBe(true);
    expect(onLoopEnabledChange).not.toHaveBeenCalled();

    // Toggle off and unmount before flush: pending removal microtask must be cancelled.
    act(() => {
      root?.render(buildTree(false, "agent", 2));
    });
    expect(microtasks.queue.length).toBe(1);
    act(() => {
      root?.unmount();
    });
    root = null;
    microtasks.flush();

    expect(hasLoopSegment(editorStateToRichSegments(capturedEditor!))).toBe(true);
    expect(onLoopEnabledChange).not.toHaveBeenCalled();

    // Error during editor.update still resets skipEditorSyncRef.current via finally.
    renderTree(buildTree(true));
    vi.spyOn(capturedEditor!, "update").mockImplementationOnce(() => {
      throw new Error("simulated loop write failure");
    });
    expect(() => microtasks.flush()).toThrow("simulated loop write failure");
    expect(skipEditorSyncRef.current).toBe(false);

    microtasks.restore();
  });
});
