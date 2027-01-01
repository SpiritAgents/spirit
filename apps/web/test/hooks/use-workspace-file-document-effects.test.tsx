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
import type { WorkspaceReadTextFileResult } from "@spiritagent/api/types";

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
  test("does not re-read disk or overwrite unsaved draft when selectedEntry is recreated with the same path", async () => {
    const readWorkspaceTextFile = vi.fn(async (): Promise<WorkspaceReadTextFileResult> => ({
      text: "disk-v1",
    }));

    const baseProps: Omit<UseWorkspaceFileDocumentOptions, "selectedEntry" | "selectedPath"> = {
      workspaceRoot: "/ws",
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

  test.each([
    { nextPath: "b.png", expectedMime: "image/webp" },
    { nextPath: "a.png", expectedMime: "image/jpeg" },
  ])(
    "a pending image refresh is superseded only by a matching invalidation: $nextPath",
    async ({ nextPath, expectedMime }) => {
      const first = Promise.withResolvers<WorkspaceReadTextFileResult>();
      const second = Promise.withResolvers<WorkspaceReadTextFileResult>();
      const readWorkspaceTextFile = vi
        .fn<UseWorkspaceFileDocumentOptions["readWorkspaceTextFile"]>()
        .mockResolvedValueOnce({ text: "", image: { mimeType: "image/png" } })
        .mockReturnValueOnce(first.promise)
        .mockReturnValueOnce(second.promise);
      const { Harness, latest } = makeDocHarness();
      const view = (revision: number, path: string) => (
        <Harness
          workspaceRoot="/ws"
          selectedEntry={{ kind: "workspace", relativePath: "a.png" }}
          selectedPath="a.png"
          readWorkspaceTextFile={readWorkspaceTextFile}
          writeWorkspaceTextFile={vi.fn()}
          readHostTextFile={vi.fn()}
          writeHostTextFile={vi.fn()}
          onClearEditorRevealLocation={vi.fn()}
          workspaceContentInvalidation={{ revision, paths: [path], reason: "agent-file-change" }}
        />
      );
      const { rerender } = render(view(0, "a.png"));
      await act(async () => Promise.resolve());
      expect(latest.current!.doc).toMatchObject({ status: "image", mimeType: "image/png" });

      rerender(view(1, "a.png"));
      rerender(view(2, nextPath));
      expect(readWorkspaceTextFile).toHaveBeenCalledTimes(nextPath === "a.png" ? 3 : 2);
      await act(async () => second.resolve({ text: "", image: { mimeType: "image/jpeg" } }));
      await act(async () => first.resolve({ text: "", image: { mimeType: "image/webp" } }));
      expect(latest.current!.doc).toMatchObject({ status: "image", mimeType: expectedMime });
    },
  );

  test("background invalidation reload does not overwrite a newly selected file or in-flight user typing", async () => {
    const reloadAForSwitch = Promise.withResolvers<WorkspaceReadTextFileResult>();
    const reloadAForTyping = Promise.withResolvers<WorkspaceReadTextFileResult>();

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
      workspaceRoot: "/ws",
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

    await act(async () => {
      reloadAForSwitch.resolve({ text: "a-stale-v3" });
      await Promise.resolve();
    });

    expect(latest.current!.draftText).toBe("b-v1");
    expect(latest.current!.savedText).toBe("b-v1");
    expect(latest.current!.doc?.status === "ready" ? latest.current!.doc.text : "").toBe("b-v1");
  });
});

describe("workspace file saves", () => {
  async function startSave() {
    const write = Promise.withResolvers<void>();
    const { Harness, latest } = makeDocHarness();
    const view = (path: string, root = "/ws", revision = 0) => (
      <Harness
        workspaceRoot={root}
        selectedEntry={{ kind: "workspace", relativePath: path }}
        selectedPath={path}
        readWorkspaceTextFile={async () => ({ text: `${root}/${path}` })}
        writeWorkspaceTextFile={() => write.promise}
        readHostTextFile={vi.fn()}
        writeHostTextFile={vi.fn()}
        onClearEditorRevealLocation={vi.fn()}
        workspaceContentInvalidation={{ revision, paths: [path], reason: "agent-file-change" }}
      />
    );
    const { rerender, unmount } = render(view("notes.md"));
    await act(async () => Promise.resolve());
    act(() => latest.current!.setDraftText("submitted"));
    const save = latest.current!.onEditorSave("submitted");
    return { latest, write, save, view, rerender, unmount };
  }

  test.each([
    { path: "other.md", root: "/ws" },
    { path: "notes.md", root: "/ws" },
    { path: "notes.md", root: "/other" },
  ])(
    "keeps edits to a newly opened $root/$path when the old save succeeds",
    async ({ path, root }) => {
      const { latest, write, save, view, rerender } = await startSave();
      if (root === "/ws" && path === "notes.md") {
        rerender(view("other.md"));
      }
      rerender(view(path, root));
      await act(async () => Promise.resolve());
      act(() => latest.current!.setDraftText("new edits"));
      await act(async () => {
        write.resolve();
        await save;
      });
      expect(latest.current).toMatchObject({
        draftText: "new edits",
        savedText: `${root}/${path}`,
        doc: { status: "ready", text: `${root}/${path}`, subtitle: path },
      });
    },
  );

  test("applies a disk refresh after overlapping saves of a buffer without live draft updates", async () => {
    const first = Promise.withResolvers<void>();
    const second = Promise.withResolvers<void>();
    const writeWorkspaceTextFile = vi
      .fn<UseWorkspaceFileDocumentOptions["writeWorkspaceTextFile"]>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const { Harness, latest } = makeDocHarness();
    const view = (revision: number) => (
      <Harness
        workspaceRoot="/ws"
        selectedEntry={{ kind: "workspace", relativePath: "main.ts" }}
        selectedPath="main.ts"
        readWorkspaceTextFile={async () => ({ text: revision === 0 ? "A" : "D" })}
        writeWorkspaceTextFile={writeWorkspaceTextFile}
        readHostTextFile={vi.fn()}
        writeHostTextFile={vi.fn()}
        onClearEditorRevealLocation={vi.fn()}
        workspaceContentInvalidation={{ revision, paths: ["main.ts"], reason: "agent-file-change" }}
      />
    );
    const { rerender } = render(view(0));
    await act(async () => Promise.resolve());
    expect(latest.current!.draftText).toBe("A");

    const saveB = latest.current!.onEditorSave("B");
    const saveC = latest.current!.onEditorSave("C");
    await act(async () => {
      first.resolve();
      await saveB;
    });
    await act(async () => {
      second.resolve();
      await saveC;
    });
    expect(latest.current).toMatchObject({
      draftText: "C",
      savedText: "C",
      doc: { status: "ready", text: "C" },
    });

    rerender(view(1));
    await act(async () => Promise.resolve());
    expect(latest.current).toMatchObject({
      draftText: "D",
      savedText: "D",
      doc: { status: "ready", text: "D" },
    });
  });

  test.each([
    { action: "typing", draftText: "still typing" },
    { action: "undo", draftText: "/ws/notes.md" },
  ])(
    "preserves Markdown $action and updates the baseline across a matching invalidation",
    async ({ draftText }) => {
      const { latest, write, save, view, rerender } = await startSave();
      rerender(view("notes.md", "/ws", 1));
      act(() => latest.current!.setDraftText(draftText));
      await act(async () => {
        write.resolve();
        await save;
      });
      expect(latest.current).toMatchObject({
        draftText,
        savedText: "submitted",
        doc: { status: "ready", text: "submitted" },
      });
    },
  );

  test.each(["current", "reopened", "unmounted"])(
    "reports a failed save only to its original document (%s)",
    async (target) => {
      const { latest, write, save, view, rerender, unmount } = await startSave();
      if (target === "reopened") {
        rerender(view("other.md"));
        rerender(view("notes.md"));
        await act(async () => Promise.resolve());
      } else if (target === "unmounted") {
        unmount();
      }
      const error = new Error("Write failed");
      await act(async () => {
        write.reject(error);
        await expect(save).rejects.toBe(error);
      });
      expect(latest.current!.saveError).toBe(target === "current" ? error.message : "");
      expect(latest.current!.savedText).toBe("/ws/notes.md");
    },
  );
});

describe("useWorkspaceFilesTabCallbacks & useFileTreeResize regressions", () => {
  test("resets dirty state on entry change without effect setState and stays StrictMode-safe", () => {
    const onTitleChange = vi.fn();
    const onDirtyChange = vi.fn();
    const onFilesWorkspacePathChange = vi.fn();
    const onFilesViewModeChange = vi.fn();

    const latest: { current: ReturnType<typeof useWorkspaceFilesTabCallbacks> | null } = {
      current: null,
    };
    function Harness(props: UseWorkspaceFilesTabCallbacksOptions) {
      latest.current = useWorkspaceFilesTabCallbacks(props);
      return null;
    }

    const baseProps: Omit<UseWorkspaceFilesTabCallbacksOptions, "selectedEntry"> = {
      markdownViewMode: "edit",
      isPreviewVisible: false,
      draftText: "a",
      savedText: "a",
      onTitleChange,
      onDirtyChange,
      onFilesWorkspacePathChange,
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

  test("syncs onFilesViewModeChange when prop-driven file reveal changes markdownViewMode on an already-selected entry", () => {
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
        markdownViewMode: nav.markdownViewMode,
        isPreviewVisible: false,
        draftText: "",
        savedText: "",
        onFilesViewModeChange,
      });
      latest.current = { nav, callbacks };
      return null;
    }

    const baseNavProps: UseWorkspaceFileNavigationOptions = {
      autoRevealFileNonce: 0,
      fileRevealEnabled: false,
      fileRevealPath: "",
      fileRevealAbsolutePath: "",
      fileRevealScope: "workspace",
      fileRevealViewMode: "edit",
      fileRevealDirectoryOnly: false,
      fileRevealLocation: null,
    };

    const { rerender } = render(
      <StrictMode>
        <Harness {...baseNavProps} />
      </StrictMode>,
    );

    expect(latest.current!.nav.selectedEntry).toBeNull();
    expect(onFilesViewModeChange).not.toHaveBeenCalled();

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
