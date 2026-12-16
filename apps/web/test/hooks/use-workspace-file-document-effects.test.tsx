/** @vitest-environment jsdom */

import { act, cleanup, render } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { useFileTreeResize } from "@/components/workspace-files-tab/use-file-tree-resize";
import {
  useWorkspaceFileDocument,
  type UseWorkspaceFileDocumentOptions,
} from "@/components/workspace-files-tab/use-workspace-file-document";
import {
  useWorkspaceFileNavigation,
  type UseWorkspaceFileNavigationOptions,
} from "@/components/workspace-files-tab/use-workspace-file-navigation";
import {
  useWorkspaceFilesTabCallbacks,
  type UseWorkspaceFilesTabCallbacksOptions,
} from "@/components/workspace-files-tab/use-workspace-files-tab-callbacks";
import type { HostApi } from "@/host-api";
import type { PlanSnapshot, WorkspaceReadTextFileResult } from "@spiritagent/api/types";

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const emptyPlan: PlanSnapshot = { exists: false, path: ".spirit/plan.md", content: "" };

function makeDocHarness() {
  const latest: { current: ReturnType<typeof useWorkspaceFileDocument> | null } = { current: null };
  function Harness(props: UseWorkspaceFileDocumentOptions) {
    latest.current = useWorkspaceFileDocument(props);
    return null;
  }
  return { Harness, latest };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("useWorkspaceFileDocument effect regressions", () => {
  test("flushes recordCodeCompletionFileState on file switch, deselect, and unmount without re-running on keystrokes", async () => {
    const recordCodeCompletionFileState = vi.fn(async () => undefined);
    const api = { recordCodeCompletionFileState } as unknown as HostApi;

    const readWorkspaceTextFile = vi.fn(
      async (rel: string): Promise<WorkspaceReadTextFileResult> => ({
        text: `saved:${rel}`,
      }),
    );

    const baseProps: Omit<UseWorkspaceFileDocumentOptions, "selectedEntry" | "selectedPath"> = {
      api,
      workspaceRoot: "/ws",
      plan: emptyPlan,
      planLabel: "Plan",
      readWorkspaceTextFile,
      writeWorkspaceTextFile: vi.fn(async () => undefined),
      readHostTextFile: vi.fn(async (): Promise<WorkspaceReadTextFileResult> => ({ text: "" })),
      writeHostTextFile: vi.fn(async () => undefined),
      onClearEditorRevealLocation: vi.fn(),
    };

    const { Harness, latest } = makeDocHarness();
    const { rerender, unmount } = render(
      <Harness
        {...baseProps}
        selectedEntry={{ kind: "workspace", relativePath: "a.ts" }}
        selectedPath="a.ts"
      />,
    );

    await act(async () => {
      await Promise.resolve();
    });
    expect(latest.current!.draftText).toBe("saved:a.ts");

    // Typing keystrokes updates draftText without flushing yet.
    act(() => {
      latest.current!.setDraftText("edited:a.ts:1");
    });
    act(() => {
      latest.current!.setDraftText("edited:a.ts:2");
    });
    expect(recordCodeCompletionFileState).not.toHaveBeenCalled();

    // Switching from a.ts to b.ts flushes a.ts's exact final baseline + draft.
    rerender(
      <Harness
        {...baseProps}
        selectedEntry={{ kind: "workspace", relativePath: "b.ts" }}
        selectedPath="b.ts"
      />,
    );

    expect(recordCodeCompletionFileState).toHaveBeenCalledTimes(1);
    expect(recordCodeCompletionFileState).toHaveBeenLastCalledWith({
      relativePath: "a.ts",
      baselineText: "saved:a.ts",
      currentText: "edited:a.ts:2",
    });

    await act(async () => {
      await Promise.resolve();
    });
    act(() => {
      latest.current!.setDraftText("edited:b.ts");
    });

    // Deselecting (selectedPath -> "") must flush b.ts.
    rerender(<Harness {...baseProps} selectedEntry={null} selectedPath="" />);
    expect(recordCodeCompletionFileState).toHaveBeenCalledTimes(2);
    expect(recordCodeCompletionFileState).toHaveBeenLastCalledWith({
      relativePath: "b.ts",
      baselineText: "saved:b.ts",
      currentText: "edited:b.ts",
    });

    // Re-open c.ts, edit, and unmount: cleanup must flush c.ts.
    rerender(
      <Harness
        {...baseProps}
        selectedEntry={{ kind: "workspace", relativePath: "c.ts" }}
        selectedPath="c.ts"
      />,
    );
    await act(async () => {
      await Promise.resolve();
    });
    act(() => {
      latest.current!.setDraftText("edited:c.ts");
    });

    unmount();
    expect(recordCodeCompletionFileState).toHaveBeenCalledTimes(3);
    expect(recordCodeCompletionFileState).toHaveBeenLastCalledWith({
      relativePath: "c.ts",
      baselineText: "saved:c.ts",
      currentText: "edited:c.ts",
    });
  });

  test("does not re-read disk or overwrite unsaved draft when selectedEntry is recreated with the same path", async () => {
    const readWorkspaceTextFile = vi.fn(async (): Promise<WorkspaceReadTextFileResult> => ({
      text: "disk-v1",
    }));

    const baseProps: Omit<UseWorkspaceFileDocumentOptions, "selectedEntry" | "selectedPath"> = {
      api: null,
      workspaceRoot: "/ws",
      plan: emptyPlan,
      planLabel: "Plan",
      readWorkspaceTextFile,
      writeWorkspaceTextFile: vi.fn(async () => undefined),
      readHostTextFile: vi.fn(async (): Promise<WorkspaceReadTextFileResult> => ({ text: "" })),
      writeHostTextFile: vi.fn(async () => undefined),
      onClearEditorRevealLocation: vi.fn(),
    };

    const { Harness, latest } = makeDocHarness();
    const { rerender } = render(
      <Harness
        {...baseProps}
        selectedEntry={{ kind: "workspace", relativePath: "notes.md" }}
        selectedPath="notes.md"
      />,
    );

    await act(async () => {
      await Promise.resolve();
    });
    expect(readWorkspaceTextFile).toHaveBeenCalledTimes(1);

    act(() => {
      latest.current!.setDraftText("unsaved-edit");
    });

    // Re-render with a brand-new selectedEntry object pointing to the same relativePath.
    rerender(
      <Harness
        {...baseProps}
        selectedEntry={{ kind: "workspace", relativePath: "notes.md" }}
        selectedPath="notes.md"
      />,
    );

    await act(async () => {
      await Promise.resolve();
    });

    expect(readWorkspaceTextFile).toHaveBeenCalledTimes(1);
    expect(latest.current!.draftText).toBe("unsaved-edit");
  });

  test("background invalidation reload does not overwrite a newly selected file or in-flight user typing", async () => {
    const reloadAForSwitch = createDeferred<WorkspaceReadTextFileResult>();
    const reloadAForTyping = createDeferred<WorkspaceReadTextFileResult>();

    let readCall = 0;
    const readWorkspaceTextFile = vi.fn((rel: string): Promise<WorkspaceReadTextFileResult> => {
      readCall += 1;
      if (rel === "a.ts" && readCall === 1) {
        return Promise.resolve({ text: "a-v1" });
      }
      if (rel === "a.ts" && readCall === 2) {
        return reloadAForTyping.promise;
      }
      if (rel === "a.ts" && readCall === 3) {
        return reloadAForSwitch.promise;
      }
      if (rel === "b.ts") {
        return Promise.resolve({ text: "b-v1" });
      }
      return Promise.resolve({ text: "fallback" });
    });

    const baseProps: Omit<
      UseWorkspaceFileDocumentOptions,
      "selectedEntry" | "selectedPath" | "workspaceContentInvalidation"
    > = {
      api: null,
      workspaceRoot: "/ws",
      plan: emptyPlan,
      planLabel: "Plan",
      readWorkspaceTextFile,
      writeWorkspaceTextFile: vi.fn(async () => undefined),
      readHostTextFile: vi.fn(async (): Promise<WorkspaceReadTextFileResult> => ({ text: "" })),
      writeHostTextFile: vi.fn(async () => undefined),
      onClearEditorRevealLocation: vi.fn(),
    };

    const { Harness, latest } = makeDocHarness();
    const { rerender } = render(
      <Harness
        {...baseProps}
        selectedEntry={{ kind: "workspace", relativePath: "a.ts" }}
        selectedPath="a.ts"
      />,
    );

    await act(async () => {
      await Promise.resolve();
    });
    expect(latest.current!.draftText).toBe("a-v1");

    // Case 1: invalidation starts background reload while clean, then user starts typing before reload resolves.
    rerender(
      <Harness
        {...baseProps}
        selectedEntry={{ kind: "workspace", relativePath: "a.ts" }}
        selectedPath="a.ts"
        workspaceContentInvalidation={{
          revision: 1,
          paths: ["a.ts"],
          reason: "agent-file-change",
        }}
      />,
    );

    act(() => {
      latest.current!.setDraftText("a-user-typing");
    });

    await act(async () => {
      reloadAForTyping.resolve({ text: "a-disk-v2" });
      await Promise.resolve();
    });

    // User's unsaved edit must NOT be overwritten.
    expect(latest.current!.draftText).toBe("a-user-typing");
    expect(latest.current!.savedText).toBe("a-v1");

    // Revert back to clean so revision 2 triggers a background reload of a.ts.
    act(() => {
      latest.current!.setDraftText("a-v1");
    });

    rerender(
      <Harness
        {...baseProps}
        selectedEntry={{ kind: "workspace", relativePath: "a.ts" }}
        selectedPath="a.ts"
        workspaceContentInvalidation={{
          revision: 2,
          paths: ["a.ts"],
          reason: "agent-file-change",
        }}
      />,
    );

    // Case 2: Switch to b.ts while a.ts's background reload is still in flight.
    rerender(
      <Harness
        {...baseProps}
        selectedEntry={{ kind: "workspace", relativePath: "b.ts" }}
        selectedPath="b.ts"
        workspaceContentInvalidation={{
          revision: 2,
          paths: ["a.ts"],
          reason: "agent-file-change",
        }}
      />,
    );

    await act(async () => {
      await Promise.resolve();
    });
    expect(latest.current!.draftText).toBe("b-v1");

    // Late resolution of a.ts's background reload must NOT overwrite b.ts.
    await act(async () => {
      reloadAForSwitch.resolve({ text: "a-stale-v3" });
      await Promise.resolve();
    });

    expect(latest.current!.draftText).toBe("b-v1");
    expect(latest.current!.savedText).toBe("b-v1");
    expect(latest.current!.doc?.status === "ready" ? latest.current!.doc.text : "").toBe("b-v1");
  });
});

describe("useWorkspaceFilesTabCallbacks & useFileTreeResize regressions", () => {
  test("resets dirty state on entry change without effect setState and stays StrictMode-safe", () => {
    const onTitleChange = vi.fn();
    const onDirtyChange = vi.fn();
    const onFilesWorkspacePathChange = vi.fn();
    const onFilesPlanChange = vi.fn();
    const onFilesViewModeChange = vi.fn();

    const latest: { current: ReturnType<typeof useWorkspaceFilesTabCallbacks> | null } = {
      current: null,
    };
    function Harness(props: UseWorkspaceFilesTabCallbacksOptions) {
      latest.current = useWorkspaceFilesTabCallbacks(props);
      return null;
    }

    const baseProps: Omit<UseWorkspaceFilesTabCallbacksOptions, "selectedEntry"> = {
      planLabel: "Plan",
      markdownViewMode: "edit",
      isPreviewVisible: false,
      docReadOnly: false,
      draftText: "a",
      savedText: "a",
      onTitleChange,
      onDirtyChange,
      onFilesWorkspacePathChange,
      onFilesPlanChange,
      onFilesViewModeChange,
    };

    const { rerender } = render(
      <StrictMode>
        <Harness {...baseProps} selectedEntry={{ kind: "workspace", relativePath: "src/a.ts" }} />
      </StrictMode>,
    );

    act(() => {
      latest.current!.onMonacoDirtyChange(true);
    });
    expect(latest.current!.editorDirty).toBe(true);
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);

    // Switching entry resets editorDirty immediately without an effect setState.
    rerender(
      <StrictMode>
        <Harness {...baseProps} selectedEntry={{ kind: "workspace", relativePath: "src/b.ts" }} />
      </StrictMode>,
    );

    expect(latest.current!.editorDirty).toBe(false);
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
    expect(onTitleChange).toHaveBeenLastCalledWith("b.ts");
    expect(onFilesWorkspacePathChange).toHaveBeenLastCalledWith("src/b.ts");
  });

  test("syncs onFilesViewModeChange when prop-driven file or plan reveal changes markdownViewMode on an already-selected entry", () => {
    const onFilesViewModeChange = vi.fn();

    const latest: {
      current: {
        nav: ReturnType<typeof useWorkspaceFileNavigation>;
        callbacks: ReturnType<typeof useWorkspaceFilesTabCallbacks>;
      } | null;
    } = { current: null };

    function Harness(props: UseWorkspaceFileNavigationOptions) {
      const nav = useWorkspaceFileNavigation(props);
      const callbacks = useWorkspaceFilesTabCallbacks({
        selectedEntry: nav.selectedEntry,
        planLabel: "Plan",
        markdownViewMode: nav.markdownViewMode,
        isPreviewVisible: false,
        docReadOnly: false,
        draftText: "",
        savedText: "",
        onFilesViewModeChange,
      });
      latest.current = { nav, callbacks };
      return null;
    }

    const baseNavProps: UseWorkspaceFileNavigationOptions = {
      autoRevealPlanNonce: 0,
      planRevealEnabled: false,
      autoRevealFileNonce: 0,
      fileRevealEnabled: false,
      fileRevealPath: "",
      fileRevealAbsolutePath: "",
      fileRevealScope: "workspace",
      fileRevealViewMode: "edit",
      fileRevealDirectoryOnly: false,
      fileRevealLine: null,
      fileRevealColumn: null,
    };

    const { rerender } = render(
      <StrictMode>
        <Harness {...baseNavProps} />
      </StrictMode>,
    );

    expect(latest.current!.nav.selectedEntry).toBeNull();
    expect(onFilesViewModeChange).not.toHaveBeenCalled();

    // Initial prop-driven file reveal opens README.md in preview mode.
    rerender(
      <StrictMode>
        <Harness
          {...baseNavProps}
          autoRevealFileNonce={1}
          fileRevealEnabled
          fileRevealPath="README.md"
          fileRevealViewMode="preview"
        />
      </StrictMode>,
    );

    expect(latest.current!.nav.selectedEntry).toEqual({
      kind: "workspace",
      relativePath: "README.md",
    });
    expect(latest.current!.nav.markdownViewMode).toBe("preview");
    expect(onFilesViewModeChange).toHaveBeenCalledTimes(1);
    expect(onFilesViewModeChange).toHaveBeenLastCalledWith("preview");

    // Subsequent prop-driven file reveal targets the SAME README.md in edit mode.
    rerender(
      <StrictMode>
        <Harness
          {...baseNavProps}
          autoRevealFileNonce={2}
          fileRevealEnabled
          fileRevealPath="README.md"
          fileRevealViewMode="edit"
        />
      </StrictMode>,
    );

    expect(latest.current!.nav.markdownViewMode).toBe("edit");
    expect(onFilesViewModeChange).toHaveBeenCalledTimes(2);
    expect(onFilesViewModeChange).toHaveBeenLastCalledWith("edit");

    // Another prop-driven file reveal targets the SAME README.md back in preview mode.
    rerender(
      <StrictMode>
        <Harness
          {...baseNavProps}
          autoRevealFileNonce={3}
          fileRevealEnabled
          fileRevealPath="README.md"
          fileRevealViewMode="preview"
        />
      </StrictMode>,
    );

    expect(latest.current!.nav.markdownViewMode).toBe("preview");
    expect(onFilesViewModeChange).toHaveBeenCalledTimes(3);
    expect(onFilesViewModeChange).toHaveBeenLastCalledWith("preview");

    // Prop-driven plan reveal selects plan in preview mode (already reported "preview").
    rerender(
      <StrictMode>
        <Harness
          {...baseNavProps}
          autoRevealPlanNonce={1}
          planRevealEnabled
          autoRevealFileNonce={3}
          fileRevealEnabled={false}
          fileRevealPath="README.md"
          fileRevealViewMode="preview"
        />
      </StrictMode>,
    );

    expect(latest.current!.nav.selectedEntry).toEqual({ kind: "plan" });
    expect(latest.current!.nav.markdownViewMode).toBe("preview");
    expect(onFilesViewModeChange).toHaveBeenCalledTimes(3);

    // User switches the selected plan entry to edit mode.
    act(() => {
      latest.current!.nav.onToggleMarkdownViewMode("edit");
    });

    expect(latest.current!.nav.markdownViewMode).toBe("edit");
    expect(onFilesViewModeChange).toHaveBeenCalledTimes(4);
    expect(onFilesViewModeChange).toHaveBeenLastCalledWith("edit");

    // Prop-driven plan reveal fires again while plan is already selected: must report "preview".
    rerender(
      <StrictMode>
        <Harness
          {...baseNavProps}
          autoRevealPlanNonce={2}
          planRevealEnabled
          autoRevealFileNonce={3}
          fileRevealEnabled={false}
          fileRevealPath="README.md"
          fileRevealViewMode="preview"
        />
      </StrictMode>,
    );

    expect(latest.current!.nav.selectedEntry).toEqual({ kind: "plan" });
    expect(latest.current!.nav.markdownViewMode).toBe("preview");
    expect(onFilesViewModeChange).toHaveBeenCalledTimes(5);
    expect(onFilesViewModeChange).toHaveBeenLastCalledWith("preview");
  });

  test("useFileTreeResize attaches and disconnects ResizeObserver via React 19 callback ref cleanup", () => {
    const observe = vi.fn();
    const disconnect = vi.fn();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe = observe;
        unobserve() {}
        disconnect = disconnect;
      },
    );

    function Harness() {
      const { handleSplitContainerRef } = useFileTreeResize();
      return <div ref={handleSplitContainerRef} />;
    }

    const { unmount } = render(<Harness />);
    expect(observe).toHaveBeenCalledTimes(1);
    expect(disconnect).not.toHaveBeenCalled();

    unmount();
    expect(disconnect).toHaveBeenCalledTimes(1);
  });
});
