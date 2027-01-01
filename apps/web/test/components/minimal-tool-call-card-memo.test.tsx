/** @vitest-environment jsdom */

import "./setup";

import { Profiler } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { ExecuteToolExpandedBody, MinimalToolCallCard } from "@/components/minimal-tool-call-card";
import { ToolCallDiffHostProvider } from "@/components/tool-call-diff-host-context";
import * as lineDeltaMod from "@/lib/edit-file-line-delta";
import { toolCardFileNameDetailClass } from "@/lib/file-tool-lsp-diagnostics-display";
import i18n from "@/lib/i18n";
import * as toolDisplayMod from "@/lib/tool-call-display";
import { TooltipProvider } from "@spiritagent/ui/tooltip";
import type { ToolBlockSnapshot } from "@spiritagent/api/types";

afterEach(() => {
  vi.restoreAllMocks();
});

test("MinimalToolCallCard resolves line delta once per card and skips parent re-renders when props are stable", () => {
  const deltaSpy = vi.spyOn(lineDeltaMod, "resolveToolLineDeltaForDisplay");
  const summarySpy = vi.spyOn(toolDisplayMod, "getToolCallSummaryParts");
  const shimmerSpy = vi.spyOn(toolDisplayMod, "toolCallPhaseShowsShimmer");
  const tool: ToolBlockSnapshot = {
    toolCallId: "edit-1",
    toolName: "edit_file",
    phase: "succeeded",
    headline: "Edited",
    headlineDetail: "src/app.ts",
    argsExcerpt: JSON.stringify({
      path: "src/app.ts",
      old_string: "const a = 1;",
      new_string: "const a = 2;\nconst b = 3;",
    }),
    detailLines: [],
  };

  const onOpenReadFile = vi.fn();

  const view = (tick: number) => (
    <TooltipProvider>
      <div data-tick={tick}>
        <MinimalToolCallCard tool={tool} workspaceRoot="/repo" onOpenReadFile={onOpenReadFile} />
      </div>
    </TooltipProvider>
  );

  const { rerender } = render(view(0));
  expect(deltaSpy).toHaveBeenCalledTimes(1);
  expect(summarySpy).toHaveBeenCalledTimes(1);
  expect(shimmerSpy).toHaveBeenCalledTimes(1);

  for (let tick = 1; tick <= 5; tick += 1) {
    rerender(view(tick));
  }
  expect(deltaSpy).toHaveBeenCalledTimes(1);
  expect(summarySpy).toHaveBeenCalledTimes(1);
  // toolCallPhaseShowsShimmer runs unconditionally in MinimalToolCallCard's render body;
  // staying at 1 confirms React.memo bailed out on all 5 parent re-renders.
  expect(shimmerSpy).toHaveBeenCalledTimes(1);
});

test("MinimalToolCallCard re-translates memoized summary when UI language changes", async () => {
  await i18n.changeLanguage("en-US");
  const tool: ToolBlockSnapshot = {
    toolCallId: "read-1",
    toolName: "read_file",
    phase: "succeeded",
    headline: "Read",
    headlineDetail: "src/app.ts",
    detailLines: [],
  };

  render(
    <TooltipProvider>
      <MinimalToolCallCard tool={tool} workspaceRoot="/repo" />
    </TooltipProvider>,
  );
  const englishLabel = i18n.t("tool.read");
  expect(screen.getByText(englishLabel)).toBeTruthy();

  try {
    await act(async () => {
      await i18n.changeLanguage("zh-Hans-CN");
    });
    const chineseLabel = i18n.t("tool.read");
    expect(chineseLabel).not.toBe(englishLabel);
    expect(screen.getByText(chineseLabel)).toBeTruthy();
  } finally {
    await act(async () => {
      await i18n.changeLanguage("en-US");
    });
  }
});

test("read previews enable navigation and show the range once the request is complete", () => {
  const onOpenReadFile = vi.fn();
  const tool: ToolBlockSnapshot = {
    toolName: "read_file",
    phase: "preview",
    headline: "Read",
    detailLines: [],
    argsExcerpt: '{"path":"/repo/src/index.ts"',
  };
  const view = (snapshot: ToolBlockSnapshot, workspaceRoot: string) => (
    <TooltipProvider>
      <MinimalToolCallCard
        tool={snapshot}
        workspaceRoot={workspaceRoot}
        onOpenReadFile={onOpenReadFile}
      />
    </TooltipProvider>
  );
  const { rerender } = render(view(tool, "/repo"));
  expect(screen.queryByRole("button")).toBeNull();

  const complete = {
    ...tool,
    argsExcerpt: JSON.stringify({ path: "/repo/src/index.ts", offset: 3, limit: 4 }),
  };
  rerender(view(complete, "/repo"));
  fireEvent.click(screen.getByRole("button", { name: /index\.ts 3 - 6/ }));
  expect(onOpenReadFile).toHaveBeenLastCalledWith({
    scope: "workspace",
    relativePath: "src/index.ts",
    viewMode: "edit",
  });
  rerender(view(complete, "/other"));
  fireEvent.click(screen.getByRole("button"));
  expect(onOpenReadFile).toHaveBeenLastCalledWith({
    scope: "external",
    absolutePath: "/repo/src/index.ts",
    viewMode: "edit",
  });
});

test("ExecuteToolExpandedBody avoids re-rendering when polled log text is unchanged", async () => {
  vi.useFakeTimers();
  try {
    const readHostTextFile = vi.fn(async () => ({ text: "line 1\nline 2\n" }));
    const tool: ToolBlockSnapshot = {
      toolCallId: "exec-bg",
      toolName: "execute",
      phase: "running",
      headline: "Executing",
      detailLines: [],
      backgroundTask: {
        version: 1,
        id: "bg-1",
        runtimeId: "rt-1",
        toolCallId: "exec-bg",
        kind: "execute",
        status: "running",
        input: "run",
        argumentsJson: "{}",
        owner: { id: "o-1", pid: 1 },
        ownerSessionId: "s-1",
        background: true,
        outputPath: "/workspace/.log",
        startedAtUnixMs: 1,
        updatedAtUnixMs: 1,
        elapsedMs: 1,
      },
    };

    let commits = 0;
    render(
      <ToolCallDiffHostProvider value={{ readHostTextFile }}>
        <Profiler
          id="exec-body"
          onRender={() => {
            commits += 1;
          }}
        >
          <ExecuteToolExpandedBody tool={tool} open />
        </Profiler>
      </ToolCallDiffHostProvider>,
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(readHostTextFile).toHaveBeenCalledTimes(1);
    const commitsAfterFirstRead = commits;

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_100);
    });
    expect(readHostTextFile.mock.calls.length).toBeGreaterThanOrEqual(4);
    expect(commits).toBe(commitsAfterFirstRead);
  } finally {
    vi.useRealTimers();
  }
});

test("MinimalToolCallCard renders shell command at secondary detail tone when reason is absent", async () => {
  const originalLocale = i18n.language;
  await i18n.changeLanguage("en-US");
  try {
    const withoutReason: ToolBlockSnapshot = {
      toolCallId: "shell-no-reason",
      toolName: "shell",
      phase: "succeeded",
      headline: "Ran",
      headlineDetail: "git status",
      argsExcerpt: JSON.stringify({ name: "shell", command: "git status", cwd: "/repo" }),
      detailLines: [],
    };
    const withReason: ToolBlockSnapshot = {
      toolCallId: "shell-with-reason",
      toolName: "shell",
      phase: "succeeded",
      headline: "Check git status",
      headlineDetail: "git diff",
      argsExcerpt: JSON.stringify({
        name: "shell",
        command: "git diff",
        reason: "Check git status",
      }),
      detailLines: [],
    };

    render(
      <TooltipProvider>
        <MinimalToolCallCard tool={withoutReason} workspaceRoot="/repo" />
        <MinimalToolCallCard tool={withReason} workspaceRoot="/repo" />
      </TooltipProvider>,
    );

    const twoLevelCommand = screen.getByText("git status");
    expect(twoLevelCommand.className).toContain("text-foreground-subtle");
    expect(twoLevelCommand.className).not.toContain(toolCardFileNameDetailClass);

    const threeLevelReason = screen.getByText("Check git status");
    const threeLevelCommand = screen.getByText("git diff");
    expect(threeLevelReason.className).toContain("text-foreground-subtle");
    expect(threeLevelCommand.className).toContain(toolCardFileNameDetailClass);
  } finally {
    await act(async () => {
      await i18n.changeLanguage(originalLocale);
    });
  }
});
