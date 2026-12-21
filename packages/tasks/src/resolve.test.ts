import assert from "node:assert/strict";
import { test } from "vitest";

import { resolveWorkspaceTasks } from "./resolve.js";
import { buildTaskInvocation } from "./runtime/quoting.js";
import type { LoadedTaskFile, TaskFileSourceKind, TaskPlatform } from "./schema.js";
import type { TaskVariableContext } from "./variables.js";

const CONTEXT: TaskVariableContext = {
  workspaceFolder: "/ws",
  cwd: "/ws",
  userHome: "/home/user",
  env: { TOKEN: "secret" },
  pathSeparator: "/",
};

function loaded(path: string, sourceKind: TaskFileSourceKind, json: unknown): LoadedTaskFile {
  return { path, sourceKind, json, rawText: "" };
}

function spiritJson(tasks: unknown[], extra: Record<string, unknown> = {}): LoadedTaskFile {
  return loaded("/repo/.spirit/tasks.json", "workspace", { schemaVersion: 1, ...extra, tasks });
}

function vscodeJson(tasks: unknown[], extra: Record<string, unknown> = {}): LoadedTaskFile {
  return loaded("/repo/.vscode/tasks.json", "vscode-compat", {
    version: "2.0.0",
    ...extra,
    tasks,
  });
}

function resolve(
  files: LoadedTaskFile[],
  context: TaskVariableContext = CONTEXT,
  platform: TaskPlatform = "linux",
) {
  return resolveWorkspaceTasks({ files, variableContext: context, platform });
}

test("resolved task invocations preserve process argv and apply shell overrides", () => {
  const result = resolve([
    spiritJson([
      {
        label: "build",
        type: "process",
        command: { value: "my tool", quoting: "strong" },
        args: ["--flag", { value: "some value", quoting: "weak" }],
        dependsOn: ["prep"],
        runOptions: { instanceLimit: 3 },
        presentation: { panel: "dedicated", close: true },
        icon: { id: "gear" },
      },
      {
        label: "prep",
        command: "a | b",
        args: ["app directory"],
        options: { shell: { executable: "/bin/zsh", args: ["-l", "-c"] } },
      },
      { label: "debug", type: "process", command: ["node", "--inspect"], args: ["app.js"] },
    ]),
  ]);
  const shell = { executable: "/bin/sh", args: ["-c"] };
  assert.deepEqual(
    result.tasks.map((task) => buildTaskInvocation(task, shell)),
    [
      { file: "my tool", args: ["--flag", "some value"] },
      { file: "/bin/zsh", args: ["-l", "-c", 'a | b "app directory"'] },
      { file: "node", args: ["--inspect", "app.js"] },
    ],
  );
  const [build, prep] = result.tasks;
  assert.equal(build!.runOptions.instanceLimit, 3);
  assert.equal(prep!.runOptions.instanceLimit, 1);
  assert.equal(build!.presentation.panel, "dedicated");
  assert.equal(build!.presentation.close, true);
  assert.equal(prep!.presentation.close, false);
  assert.equal(result.menuItems[0]!.iconId, "gear");
});

test("hide flag excludes from the menu but keeps the task runnable via dependsOn", () => {
  const result = resolve([
    spiritJson([
      { label: "hidden-helper", command: "echo helper", hide: true },
      { label: "main", command: "echo main", dependsOn: ["hidden-helper"] },
    ]),
  ]);
  assert.deepEqual(result.hiddenReasons, []);
  assert.deepEqual(
    result.tasks.map((task) => task.label),
    ["hidden-helper", "main"],
  );
  assert.deepEqual(
    result.menuItems.map((item) => item.label),
    ["main"],
  );
  assert.equal(result.tasks[0]!.hide, true);
});

test("tolerates problemMatcher in string, object, array and OS block forms", () => {
  const result = resolve([
    vscodeJson([
      { label: "pm-string", command: "make", problemMatcher: "$gcc" },
      { label: "pm-object", command: "make", problemMatcher: { owner: "cpp" } },
      { label: "pm-array", command: "make", problemMatcher: [] },
      {
        label: "pm-os-block",
        command: "make",
        linux: { command: "make linux", problemMatcher: "$gcc" },
      },
      { label: "clean", command: "make clean" },
    ]),
  ]);
  assert.deepEqual(result.hiddenReasons, []);
  assert.deepEqual(
    result.menuItems.map((item) => item.label),
    ["pm-string", "pm-object", "pm-array", "pm-os-block", "clean"],
  );
  assert.equal(result.tasks.find((task) => task.label === "pm-os-block")?.command, "make linux");
});

test("hides tasks referencing unsupported variables across command, args and options", () => {
  const result = resolve([
    vscodeJson(
      [
        { label: "v-file", command: "echo ${file}" },
        { label: "v-input", command: "echo", args: ["${input:foo}"] },
        { label: "v-config", command: "echo", options: { cwd: "${config:x}" } },
        { label: "v-command", command: "echo", options: { env: { A: "${command:x}" } } },
        {
          label: "v-selected",
          command: "echo",
          options: { shell: { executable: "${selectedText}" } },
        },
        {
          label: "v-line",
          command: "echo",
          options: { shell: { executable: "/bin/sh", args: ["${lineNumber}"] } },
        },
        { label: "v-default-build", command: ["${defaultBuildTask}"] },
        { label: "clean", command: "echo ok" },
      ],
      { inputs: [{ id: "foo", type: "promptString" }] },
    ),
  ]);
  assert.deepEqual(
    result.hiddenReasons.map((reason) => [reason.label, reason.rule]),
    [
      ["v-file", "unsupportedVariable"],
      ["v-input", "unsupportedVariable"],
      ["v-config", "unsupportedVariable"],
      ["v-command", "unsupportedVariable"],
      ["v-selected", "unsupportedVariable"],
      ["v-line", "unsupportedVariable"],
      ["v-default-build", "unsupportedVariable"],
    ],
  );
  assert.deepEqual(
    result.menuItems.map((item) => item.label),
    ["clean"],
  );
});

test("runOn folderOpen resolves while worktreeCreated and unknown values hide", () => {
  const result = resolve([
    spiritJson([
      { label: "on-open", command: "echo a", runOptions: { runOn: "folderOpen" } },
      { label: "on-worktree", command: "echo b", runOptions: { runOn: "worktreeCreated" } },
      { label: "on-unknown", command: "echo c", runOptions: { runOn: "whenever" } },
      { label: "clean", command: "echo d", runOptions: { runOn: "default" } },
    ]),
  ]);
  assert.deepEqual(
    result.hiddenReasons.map((reason) => [reason.label, reason.rule]),
    [
      ["on-worktree", "runOn"],
      ["on-unknown", "runOn"],
    ],
  );
  assert.deepEqual(
    result.menuItems.map((item) => item.label),
    ["on-open", "clean"],
  );
  assert.equal(
    result.tasks.find((task) => task.label === "on-open")?.runOptions.runOn,
    "folderOpen",
  );
  assert.equal(result.tasks.find((task) => task.label === "clean")?.runOptions.runOn, "default");
});

test("hides tasks using the dependsOn object form, single or inside the array", () => {
  const result = resolve([
    spiritJson([
      { label: "single", command: "echo a", dependsOn: { type: "shell" } },
      { label: "in-array", command: "echo b", dependsOn: ["missing", { task: "other" }] },
      { label: "clean", command: "echo c", dependsOn: ["single"] },
    ]),
  ]);
  // "in-array" reports the object form rather than the missing label because per-task
  // rules are evaluated before transitive propagation.
  assert.deepEqual(
    result.hiddenReasons.map((reason) => [reason.label, reason.rule]),
    [
      ["single", "dependsOnObjectForm"],
      ["in-array", "dependsOnObjectForm"],
      ["clean", "transitiveHiddenDependency"],
    ],
  );
});

test("hides tasks depending on an isBackground task", () => {
  const result = resolve([
    spiritJson([
      { label: "watch", command: "echo watch", isBackground: true },
      { label: "after-watch", command: "echo after", dependsOn: ["watch"] },
    ]),
  ]);
  assert.deepEqual(
    result.hiddenReasons.map((reason) => [reason.label, reason.rule]),
    [["after-watch", "dependsOnBackground"]],
  );
  assert.deepEqual(
    result.menuItems.map((item) => item.label),
    ["watch"],
  );
});

test("rejects cyclic dependencies including self-references", () => {
  const result = resolve([
    spiritJson([
      { label: "a", command: "echo a", dependsOn: ["b"] },
      { label: "b", command: "echo b", dependsOn: ["a"] },
      { label: "self", command: "echo self", dependsOn: ["self"] },
      { label: "onto-cycle", command: "echo c", dependsOn: ["a"] },
    ]),
  ]);
  assert.deepEqual(
    result.hiddenReasons.map((reason) => [reason.label, reason.rule]),
    [
      ["a", "cyclicDependency"],
      ["b", "cyclicDependency"],
      ["self", "cyclicDependency"],
      ["onto-cycle", "transitiveHiddenDependency"],
    ],
  );
});

test("hides tasks depending on hidden or nonexistent labels, transitively", () => {
  const result = resolve([
    spiritJson([
      { label: "hidden", command: "echo ${file}" },
      { label: "on-hidden", command: "echo a", dependsOn: ["hidden"] },
      { label: "on-transitive", command: "echo b", dependsOn: ["on-hidden"] },
      { label: "on-missing", command: "echo c", dependsOn: ["does-not-exist"] },
      { label: "clean", command: "echo d" },
    ]),
  ]);
  assert.deepEqual(
    result.hiddenReasons.map((reason) => [reason.label, reason.rule]),
    [
      ["hidden", "unsupportedVariable"],
      ["on-hidden", "transitiveHiddenDependency"],
      ["on-transitive", "transitiveHiddenDependency"],
      ["on-missing", "transitiveHiddenDependency"],
    ],
  );
  assert.deepEqual(
    result.menuItems.map((item) => item.label),
    ["clean"],
  );
});

test("hides tasks referencing workspace variables when no workspaceFolder is available", () => {
  const context: TaskVariableContext = {
    cwd: "/tmp",
    userHome: "/home/user",
    env: {},
    pathSeparator: "/",
  };
  const result = resolve(
    [
      spiritJson([
        { label: "needs-ws", command: "${workspaceFolder}/build.sh" },
        { label: "needs-ws-base", command: "echo ${workspaceFolderBasename}" },
        { label: "fine", command: "echo ${cwd}" },
      ]),
    ],
    context,
  );
  assert.deepEqual(
    result.hiddenReasons.map((reason) => [reason.label, reason.rule]),
    [
      ["needs-ws", "unresolvableWorkspaceVariable"],
      ["needs-ws-base", "unresolvableWorkspaceVariable"],
    ],
  );
  assert.deepEqual(
    result.menuItems.map((item) => item.label),
    ["fine"],
  );
});

test("hides tasks without a command as invalidTask, process and shell alike", () => {
  const result = resolve([
    spiritJson([
      { label: "process-no-command", type: "process" },
      { label: "shell-no-command", type: "shell" },
      { label: "shell-default-no-command" },
    ]),
    vscodeJson([{ label: "inherits-command" }], { command: "global-command" }),
  ]);
  assert.deepEqual(
    result.hiddenReasons.map((reason) => [reason.label, reason.rule]),
    [
      ["process-no-command", "invalidTask"],
      ["shell-no-command", "invalidTask"],
      ["shell-default-no-command", "invalidTask"],
    ],
  );
  assert.deepEqual(
    result.menuItems.map((item) => item.label),
    ["inherits-command"],
  );
  assert.equal(result.tasks[0]!.command, "global-command");
});

test("substitutes supported variables into the resolved run spec", () => {
  const result = resolve([
    spiritJson([
      {
        label: "vars",
        command:
          "echo ${workspaceFolder} ${workspaceFolderBasename} ${cwd} ${userHome} ${env:TOKEN} ${/} ${pathSeparator}",
        args: ["--token", "${env:TOKEN}"],
        options: {
          cwd: "${workspaceFolder}/sub",
          env: { PATH: "${userHome}/bin" },
          shell: { executable: "${workspaceFolder}/tool/sh", args: ["-c"] },
        },
      },
    ]),
  ]);
  assert.deepEqual(result.hiddenReasons, []);
  const task = result.tasks[0]!;
  assert.equal(task.command, "echo /ws ws /ws /home/user secret / /");
  assert.deepEqual(task.args, ["--token", "secret"]);
  assert.deepEqual(task.options, {
    cwd: "/ws/sub",
    env: { PATH: "/home/user/bin" },
    shell: { executable: "/ws/tool/sh", args: ["-c"] },
  });
});

test("dedupes same-label tasks by source priority for menu and dependsOn resolution", () => {
  const workspace = spiritJson([
    { label: "shared", command: "ws-shared" },
    { label: "dep", command: "ws-dep" },
    { label: "ws-only", command: "ws-only" },
  ]);
  const user = loaded("/data/tasks.json", "user", {
    schemaVersion: 1,
    tasks: [
      { label: "shared", command: "user-shared" },
      { label: "use-dep", command: "user-use", dependsOn: ["dep"] },
      { label: "user-only", command: "user-only" },
    ],
  });
  const vscode = vscodeJson([
    { label: "shared", command: "vs-shared" },
    { label: "dep", command: "vs-dep", isBackground: true },
    { label: "vs-only", command: "vs-only" },
  ]);
  const result = resolve([vscode, user, workspace]);
  assert.deepEqual(result.hiddenReasons, []);
  assert.deepEqual(
    result.menuItems.map((item) => item.label),
    ["shared", "dep", "ws-only", "use-dep", "user-only", "vs-only"],
  );
  const shared = result.tasks[0]!;
  assert.equal(shared.command, "ws-shared");
  assert.equal(shared.sourceFile, "/repo/.spirit/tasks.json");
  assert.equal(shared.key, "/repo/.spirit/tasks.json#shared");
  // The workspace dependency wins, so the background VS Code entry cannot hide use-dep.
  const useDep = result.tasks.find((task) => task.label === "use-dep");
  assert.ok(useDep);
  assert.deepEqual(useDep.dependsOn, ["dep"]);
});

test("detects overlapping cycles, cycles through pre-hidden nodes, and deep transitive chains", () => {
  const result = resolve([
    spiritJson([
      // Figure-8 overlapping cycle: a <-> b and b <-> c
      { label: "a", command: "echo a", dependsOn: ["b"] },
      { label: "b", command: "echo b", dependsOn: ["a", "c"] },
      { label: "c", command: "echo c", dependsOn: ["b"] },
      // Cycle passing through a node hidden by a per-task rule
      { label: "bad-var", command: "echo ${file}", dependsOn: ["cycle-with-bad"] },
      { label: "cycle-with-bad", command: "echo ok", dependsOn: ["bad-var"] },
      // Transitive chain defined in reverse dependency order
      { label: "leaf-caller", command: "echo leaf", dependsOn: ["mid-caller"] },
      { label: "mid-caller", command: "echo mid", dependsOn: ["a"] },
      { label: "healthy", command: "echo healthy" },
    ]),
  ]);

  assert.deepEqual(
    result.hiddenReasons.map((reason) => [reason.label, reason.rule]),
    [
      ["bad-var", "unsupportedVariable"],
      ["a", "cyclicDependency"],
      ["b", "cyclicDependency"],
      ["c", "cyclicDependency"],
      ["cycle-with-bad", "cyclicDependency"],
      ["leaf-caller", "transitiveHiddenDependency"],
      ["mid-caller", "transitiveHiddenDependency"],
    ],
  );
  assert.deepEqual(
    result.tasks.map((task) => task.label),
    ["healthy"],
  );
});
