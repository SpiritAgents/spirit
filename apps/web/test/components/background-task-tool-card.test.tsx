/** @vitest-environment jsdom */

import "./setup";

import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";

import type { BackgroundTaskRecord } from "@spiritagent/agent-core";

import { MinimalToolCallCard } from "@/components/minimal-tool-call-card";
import { toolCardFileNameDetailClass } from "@/lib/file-tool-lsp-diagnostics-display";
import i18n from "@/lib/i18n";
import type { ToolBlockSnapshot } from "@/types";

vi.mock("@/components/shell-tool-xterm-output", () => ({
  ShellToolXtermOutput: ({ text }: { text: string }) => <pre>{text}</pre>,
}));

vi.mock("@/components/shell-tool-command-highlight", () => ({
  ExecuteToolCodeHighlight: ({ code }: { code: string }) => <pre>{code}</pre>,
  ShellToolCommandHighlight: ({ command }: { command: string }) => <span>{command}</span>,
  JsonToolArgumentsHighlight: ({ argumentsJson }: { argumentsJson: string }) => (
    <pre>{argumentsJson}</pre>
  ),
}));

const SCRIPT = 'const res = await tools.shell({ command: "echo done" });\nreturn res;';

const task: BackgroundTaskRecord = {
  version: 1,
  id: "task_0123456789ab",
  sessionKey: "fixture",
  runtimeId: "main",
  toolCallId: "call-execute",
  kind: "execute",
  input: SCRIPT,
  argumentsJson: JSON.stringify({ code: SCRIPT }),
  owner: { id: "fixture", pid: 1 },
  status: "completed",
  background: true,
  outputPath: "/data/sessions/fixture/tasks/execute-task_0123456789ab.log",
  startedAtUnixMs: 100,
  updatedAtUnixMs: 300,
  endedAtUnixMs: 300,
  elapsedMs: 200,
  finalOutputPreview: "done",
  terminalEventId: "task_0123456789ab:completed",
};

const noticeTool: ToolBlockSnapshot = {
  toolCallId: `task-notice:${task.terminalEventId}`,
  toolName: "execute",
  phase: "succeeded",
  headline: "Execute Completed",
  headlineDetail: 'const res = await tools.shell({ command: "echo done" }); return res;',
  detailLines: [],
  argsExcerpt: task.argumentsJson,
  backgroundTask: task,
  backgroundTaskOutput: { text: "done\n", truncated: false },
  taskNotification: {
    eventId: task.terminalEventId!,
    origin: "background-task",
    restored: false,
  },
};

beforeEach(async () => {
  await i18n.changeLanguage("en-US");
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

test("Execute notification displays flattened script preview with command detail tone", () => {
  render(<MinimalToolCallCard tool={noticeTool} />);

  expect(screen.getByText("Execute Completed")).toBeTruthy();
  expect(
    screen.getByText('const res = await tools.shell({ command: "echo done" }); return res;')
      .className,
  ).toContain(toolCardFileNameDetailClass);
});

test("expanded background Execute notice shows script and output without task IDs or paths", async () => {
  render(<MinimalToolCallCard tool={noticeTool} onOpenReadFile={() => {}} />);

  fireEvent.click(screen.getByRole("button", { expanded: false }));

  expect(await screen.findByText("done")).toBeTruthy();
  expect(screen.queryByText(new RegExp(task.id))).toBeNull();
  expect(screen.queryByText(task.outputPath)).toBeNull();
});
