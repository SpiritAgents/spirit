import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "vitest";

import {
  loadTaskFiles,
  userTasksFilePath,
  vscodeTasksFilePath,
  workspaceTasksFilePath,
} from "./discovery.js";

async function withTempDirs(
  run: (dirs: { workspaceRoot: string; spiritDataDir: string }) => Promise<void>,
): Promise<void> {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-tasks-ws-"));
  const spiritDataDir = await mkdtemp(join(tmpdir(), "spirit-tasks-data-"));
  try {
    await run({ workspaceRoot, spiritDataDir });
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
    await rm(spiritDataDir, { recursive: true, force: true });
  }
}

async function writeJson(filePath: string, contents: string): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, contents, "utf8");
}

test("loadTaskFiles loads all three sources in priority order", async () => {
  await withTempDirs(async ({ workspaceRoot, spiritDataDir }) => {
    await writeJson(
      workspaceTasksFilePath(workspaceRoot),
      JSON.stringify({ schemaVersion: 1, tasks: [{ label: "ws", command: "a" }] }),
    );
    await writeJson(
      userTasksFilePath(spiritDataDir),
      JSON.stringify({ schemaVersion: 1, tasks: [{ label: "user", command: "b" }] }),
    );
    await writeJson(
      vscodeTasksFilePath(workspaceRoot),
      JSON.stringify({ version: "2.0.0", tasks: [{ label: "vs", command: "c" }] }),
    );

    const files = await loadTaskFiles({ workspaceRoot, spiritDataDir });
    assert.deepEqual(
      files.map((file) => file.sourceKind),
      ["workspace", "user", "vscode-compat"],
    );
    assert.deepEqual(
      files.map((file) => file.path),
      [
        workspaceTasksFilePath(workspaceRoot),
        userTasksFilePath(spiritDataDir),
        vscodeTasksFilePath(workspaceRoot),
      ],
    );
  });
});

test("loadTaskFiles validates each file against its source format", async () => {
  await withTempDirs(async (dirs) => {
    const workspace = workspaceTasksFilePath(dirs.workspaceRoot);
    const vscode = vscodeTasksFilePath(dirs.workspaceRoot);
    for (const [spiritHeader, vscodeHeader] of [
      [{}, {}],
      [{ schemaVersion: 2 }, { version: "1.0.0" }],
      [{ schemaVersion: "1" }, { schemaVersion: 1 }],
      [{ version: "2.0.0" }, { version: 2 }],
    ]) {
      await writeJson(workspace, JSON.stringify({ ...spiritHeader, tasks: [] }));
      await writeJson(vscode, JSON.stringify({ ...vscodeHeader, tasks: [] }));
      assert.deepEqual(await loadTaskFiles(dirs), []);
    }
  });
});

test("loadTaskFiles parses JSONC .vscode files with comments and trailing commas", async () => {
  await withTempDirs(async ({ workspaceRoot, spiritDataDir }) => {
    const jsonc = `{
  // line comment before the version
  "version": "2.0.0", // line comment after a value
  /* block comment
     spanning lines */
  "tasks": [
    {
      "label": "build", /* inline block */
      "command": "echo // not a comment",
      "args": ["a", "b",],
    },
    {
      "label": "escaped",
      "command": "echo \\"quoted /* still string */\\" tail",
      "detail": "http://not-a-comment.example",
    },
  ],
}
`;
    await writeJson(vscodeTasksFilePath(workspaceRoot), jsonc);

    const files = await loadTaskFiles({ workspaceRoot, spiritDataDir });
    assert.equal(files.length, 1);
    assert.equal(files[0]!.sourceKind, "vscode-compat");
    assert.equal(files[0]!.rawText, jsonc);
    const json = files[0]!.json as {
      version: string;
      tasks: { label: string; command: string; args?: string[]; detail?: string }[];
    };
    assert.equal(json.version, "2.0.0");
    assert.equal(json.tasks.length, 2);
    assert.equal(json.tasks[0]!.command, "echo // not a comment");
    assert.deepEqual(json.tasks[0]!.args, ["a", "b"]);
    assert.equal(json.tasks[1]!.command, 'echo "quoted /* still string */" tail');
    assert.equal(json.tasks[1]!.detail, "http://not-a-comment.example");
  });
});

test("only VS Code files accept comments and trailing commas", async () => {
  await withTempDirs(async (dirs) => {
    await writeJson(
      workspaceTasksFilePath(dirs.workspaceRoot),
      '{"schemaVersion": 1, /* note */ "tasks": []}',
    );
    await writeJson(userTasksFilePath(dirs.spiritDataDir), '{"schemaVersion": 1, "tasks": [],}');
    assert.deepEqual(await loadTaskFiles(dirs), []);
  });
});

test("loadTaskFiles ignores malformed JSONC", async () => {
  await withTempDirs(async (dirs) => {
    for (const input of [
      '{"version": "2.0.0", "tasks": [{"label": "x',
      '{"version": "2.0.0", "tasks": [] /* unterminated',
      '{"version": "2.0.0", "tasks": []} junk',
    ]) {
      await writeJson(vscodeTasksFilePath(dirs.workspaceRoot), input);
      assert.deepEqual(await loadTaskFiles(dirs), [], input);
    }
  });
});

test("loadTaskFiles strips trailing commas separated from closing brackets by comments", async () => {
  await withTempDirs(async ({ workspaceRoot, spiritDataDir }) => {
    const jsonc = `{
  "version": "2.0.0",
  "tasks": [
    {
      "label": "build",
      "command": "echo hi", // line comment after trailing comma
      /* block comment before closing brace */
    }, // trailing comma before comment and closing bracket
  ] /* trailing block comment */
}`;
    await writeJson(vscodeTasksFilePath(workspaceRoot), jsonc);

    const files = await loadTaskFiles({ workspaceRoot, spiritDataDir });
    assert.equal(files.length, 1);
    const parsed = files[0]!.json as { tasks: { label: string }[] };
    assert.deepEqual(
      parsed.tasks.map((task) => task.label),
      ["build"],
    );
  });
});
