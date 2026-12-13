import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import type * as TerminalPreviewModule from "../src/lib/workspace-terminal-preview";

const { mockCommandOutput, promptForWorkspace } = (await import(
  new URL("../src/lib/workspace-terminal-preview.ts", import.meta.url).href
)) as typeof TerminalPreviewModule;

const SHELL_COPY = {
  noWorkspace: "No workspace",
  retry: "Retry",
  openSystemTerminal: "Open Terminal",
  helpTitle: "Commands:",
  helpDir: "dir",
  helpTree: "tree",
  helpGitStatus: "git status",
  helpBuild: "npm run build",
  helpClear: "clear",
  typeHelp: "Type help",
  exited: (code: number) => `Exited ${code}`,
  currentWorkspace: (workspaceRoot: string) => `Current workspace: ${workspaceRoot}`,
  unsupportedCommand: (command: string) => `Unsupported: ${command}`,
};

test("promptForWorkspace renders a concise prompt from the workspace basename", () => {
  assert.equal(promptForWorkspace("D:\\spiritagent.app"), "~/spiritagent.app $ ");
  assert.equal(promptForWorkspace("D:\\spiritagent.app\\SPIRIT\\desktop"), "~/desktop $ ");
  assert.equal(promptForWorkspace("/Users/dev/my-repo/"), "~/my-repo $ ");
  assert.equal(promptForWorkspace("D:\\"), "D:\\ $ ");
  assert.equal(promptForWorkspace("/"), "/ $ ");
});

test("mockCommandOutput interpolates workspaceRoot for dir, ls, and npm run build", () => {
  const customRoot = "D:\\spiritagent.app\\SPIRIT\\desktop";
  assert.equal(mockCommandOutput("dir", customRoot, SHELL_COPY)[0], `Directory: ${customRoot}`);
  assert.equal(mockCommandOutput("ls", customRoot, SHELL_COPY)[0], `Directory: ${customRoot}`);
  assert.equal(
    mockCommandOutput("npm run build", customRoot, SHELL_COPY)[0],
    `> spiritagent.app@0.0.0 build ${customRoot}`,
  );
});

test("WorkspaceTerminalTab catches clipboard read/write rejections and guards disposed pastes", () => {
  const source = readFileSync(
    new URL("../src/components/workspace-terminal-tab.tsx", import.meta.url),
    "utf8",
  );
  assert.match(source, /navigator\.clipboard\.writeText\(text\)\.catch\(/u);
  assert.match(source, /navigator\.clipboard[\s\S]*?\.readText\(\)[\s\S]*?\.catch\(/u);
  assert.match(source, /if \(alive && !terminalDisposed && text\)/u);
});
