import { randomUUID } from "node:crypto";
import { test } from "vitest";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import {
  link,
  mkdtemp,
  mkdir,
  readFile,
  realpath,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { ToolApprovalController } from "./approval-descriptors.js";
import { NodeHostToolService, detectShellForTools, type HostToolExecutionOutput } from "./tools.js";
import { APPROVAL_FILE_PREVIEW_MAX_BYTES } from "@spiritagent/permissions/approval-file-preview";
import { SPIRIT_CONFIG_SCHEMA_VERSION, configFilePath } from "@spiritagent/config";
import { loadPermissionConfig } from "@spiritagent/permissions";

const ONE_PIXEL_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Zp1cAAAAASUVORK5CYII=";

function createMockImageFetch(): typeof fetch {
  return (async () => {
    const bytes = Buffer.from(ONE_PIXEL_PNG_BASE64, "base64");
    return {
      status: 200,
      url: "https://example.com/final-image",
      headers: new Headers({
        "content-type": "image/png",
      }),
      arrayBuffer: async () =>
        bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
      text: async () => {
        throw new Error("image response should not be read as text");
      },
    } as unknown as Response;
  }) as typeof fetch;
}

const MINIMAL_MP4_HEADER = Buffer.from([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d,
]);

test.each([
  {
    file: "image.png",
    data: Buffer.from(ONE_PIXEL_PNG_BASE64, "base64"),
    kind: "image",
    mime: "image/png",
  },
  { file: "video.mp4", data: MINIMAL_MP4_HEADER, kind: "video", mime: "video/mp4" },
  {
    file: "favicon.ico",
    data: Buffer.from([0, 0, 1, 0, 1, 0]),
    kind: "image",
    mime: "image/x-icon",
  },
])(
  "read_file attaches $file only when the model supports $kind input",
  async ({ file, data, kind, mime }) => {
    const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-media-"));
    const spiritDataDir = join(workspaceRoot, ".spirit-data");
    const path = join(workspaceRoot, file);
    try {
      await mkdir(spiritDataDir, { recursive: true });
      await writeFile(path, data);
      for (const supported of [false, true]) {
        const service = new NodeHostToolService(
          { workspaceRoot, spiritDataDir },
          {
            getModelCompatibilityProfile: () => ({
              hasExplicitCapabilities: true,
              capabilities: supported
                ? kind === "video"
                  ? { videoInput: true }
                  : { imageInput: true }
                : {},
            }),
          },
        );
        const output = await service.execute({ name: "read_file", path });
        assertHostToolExecutionOutput(output);
        const summary = JSON.parse(output.summaryText);
        assert.equal(summary.kind, kind);
        assert.equal(summary.mimeType, mime);
        assert.equal(summary.attached, supported);
        assert.equal(
          output.content.some((part) => part.type === kind),
          supported,
        );
      }
    } finally {
      await rm(workspaceRoot, { recursive: true, force: true });
    }
  },
);

test("web_fetch returns image part for supported remote image responses", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-web-fetch-image-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");

  try {
    await mkdir(spiritDataDir, { recursive: true });

    const service = new NodeHostToolService(
      { workspaceRoot, spiritDataDir },
      {
        getModelCompatibilityProfile: () => ({
          hasExplicitCapabilities: true,
          capabilities: { imageInput: true },
        }),
        webFetchLookup: async () => [{ address: "93.184.216.34", family: 4 }],
        webFetchImpl: createMockImageFetch(),
      },
    );

    const output = await service.execute({
      name: "web_fetch",
      url: "https://example.com/source-image",
    });
    assertHostToolExecutionOutput(output);
    const parsed = JSON.parse(output.summaryText) as {
      kind: string;
      url: string;
      attached: boolean;
    };
    assert.equal(parsed.kind, "image");
    assert.equal(parsed.url, "https://example.com/source-image");
    assert.equal(parsed.attached, true);
    assert.equal(
      output.content.some((part) => part.type === "image"),
      true,
    );
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("web_fetch returns blocked-image text without image part for remote image responses", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-web-fetch-blocked-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");

  try {
    await mkdir(spiritDataDir, { recursive: true });

    const service = new NodeHostToolService(
      { workspaceRoot, spiritDataDir },
      {
        getModelCompatibilityProfile: () => ({
          hasExplicitCapabilities: true,
          capabilities: {},
        }),
        webFetchLookup: async () => [{ address: "93.184.216.34", family: 4 }],
        webFetchImpl: createMockImageFetch(),
      },
    );

    const output = await service.execute({
      name: "web_fetch",
      url: "https://example.com/source-image",
    });
    assertHostToolExecutionOutput(output);
    assert.match(output.summaryText, /This model does not support image input/u);
    assert.equal(
      output.content.some((part) => part.type === "image"),
      false,
    );
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test.each([
  { kind: "image", extension: ".png", data: Buffer.from(ONE_PIXEL_PNG_BASE64, "base64") },
  { kind: "video", extension: ".mp4", data: MINIMAL_MP4_HEADER },
])(
  "read_file exempts only validated generated $kind paths and binds the authorized target",
  async ({ kind, extension, data }) => {
    const root = await mkdtemp(join(tmpdir(), "spirit-generated-read-"));
    const workspaceRoot = join(root, "workspace");
    const spiritDataDir = join(root, "data");
    const directory = join(
      spiritDataDir,
      kind === "image" ? "generated-images" : "generated-videos",
    );
    try {
      await mkdir(workspaceRoot);
      await mkdir(directory, { recursive: true });
      const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
      const path = join(directory, randomUUID() + extension);
      const request = { name: "read_file" as const, path };
      await writeFile(path, data);
      assert.deepEqual(await service.authorize(request), { kind: "allowed" });
      const output = await service.execute(request);
      assertHostToolExecutionOutput(output);
      assert.equal(JSON.parse(output.summaryText).path, await realpath(path));
      assert.ok(output.content.some((part) => part.type === kind));
      const restricted = new NodeHostToolService(
        { workspaceRoot, spiritDataDir },
        { restrictFilesystemToWorkspace: true },
      );
      assert.equal((await restricted.authorize(request)).kind, "denied");

      const other = join(root, "other" + extension);
      await link(path, other);
      assert.equal((await service.authorizeReadFilePath(path)).decision.kind, "need-approval");
      await unlink(path);
      await symlink(other, path);
      await assert.rejects(service.execute(request), /changed after authorization/u);
      assert.equal((await service.authorizeReadFilePath(path)).decision.kind, "need-approval");
      await unlink(path);
      await writeFile(path, "invalid");
      assert.equal((await service.authorizeReadFilePath(path)).decision.kind, "need-approval");
      const unissued = join(directory, "unissued" + extension);
      await writeFile(unissued, data);
      assert.equal((await service.authorizeReadFilePath(unissued)).decision.kind, "need-approval");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test.skipIf(process.platform === "win32")(
  "read_file resolves absolute parent segments through symlinks and rejects missing prefixes",
  async () => {
    const { workspaceRoot, spiritDataDir } = await createPermissionTestDirs();
    try {
      const nested = join(workspaceRoot, "actual", "nested");
      const target = join(workspaceRoot, "actual", "note.txt");
      await mkdir(nested, { recursive: true });
      await symlink(nested, join(workspaceRoot, "alias"));
      await writeFile(target, "actual");
      await writeFile(join(workspaceRoot, "note.txt"), "other");

      const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
      const resolved = await service.authorizeReadFilePath(`${workspaceRoot}/alias/../note.txt`);
      assert.equal(resolved.canonicalPath, target);
      await assert.rejects(service.authorizeReadFilePath(`${workspaceRoot}/missing/../note.txt`), {
        code: "ENOENT",
      });
    } finally {
      await rm(workspaceRoot, { recursive: true, force: true });
    }
  },
);

test.skipIf(process.platform === "win32")(
  "read_file keeps hook approval previews and execution bound to the host-allowed target",
  async () => {
    const { workspaceRoot, spiritDataDir } = await createPermissionTestDirs();
    try {
      const original = join(workspaceRoot, "a.txt");
      const replacement = join(workspaceRoot, "b.txt");
      const alias = join(workspaceRoot, "alias.txt");
      await writeFile(original, "original");
      await writeFile(replacement, "replacement");
      await symlink(original, alias);

      const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
      const request = { name: "read_file" as const, path: alias };
      assert.deepEqual(await service.authorize(request), { kind: "allowed" });
      await unlink(alias);
      await symlink(replacement, alias);

      const approval = await service.describeApproval(request);
      assert.equal(approval?.kind, "read_path");
      assert.equal(approval.path, "a.txt");
      assert.deepEqual(approval.fileContentPreview, { path: "a.txt", content: "original" });
      const output = await service.execute(request);
      assertHostToolExecutionOutput(output);
      const summary = JSON.parse(output.summaryText);
      assert.equal(summary.path, original);
      assert.equal(summary.content, "original");
    } finally {
      await rm(workspaceRoot, { recursive: true, force: true });
    }
  },
);

test("read_file reports canonical path for non-managed files", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-read-file-canonical-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");
  const nestedDir = join(workspaceRoot, "nested");
  const filePath = join(nestedDir, "note.txt");

  try {
    await mkdir(nestedDir, { recursive: true });
    await mkdir(spiritDataDir, { recursive: true });
    await writeFile(filePath, "alpha\nbeta\n");

    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    const output = await service.execute({
      name: "read_file",
      path: "./nested/../nested/note.txt",
      offset: 1,
      limit: 1,
    });

    assertHostToolExecutionOutput(output);
    // The tool reports the realpath'd canonical path; on macOS tmpdir() is a
    // /var symlink, so compare against the canonical form of the fixture.
    const parsed = JSON.parse(output.summaryText) as {
      kind: string;
      path: string;
      startLine: number;
      endLine: number;
      totalLines: number;
      truncated: boolean;
      content: string;
    };
    assert.deepEqual(parsed, {
      kind: "text",
      path: await realpath(filePath),
      startLine: 1,
      endLine: 1,
      totalLines: 3,
      truncated: true,
      content: "alpha",
    });
    assert.doesNotMatch(output.summaryText, /\.\/nested\/\.\.\/nested\/note\.txt/u);
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("grep limits search to files matched by glob", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-search-glob-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");

  try {
    await mkdir(join(workspaceRoot, "src"), { recursive: true });
    await mkdir(join(workspaceRoot, "docs"), { recursive: true });
    await mkdir(spiritDataDir, { recursive: true });
    await writeFile(join(workspaceRoot, "src", "app.ts"), "needle here\n");
    await writeFile(join(workspaceRoot, "docs", "readme.md"), "needle here\n");

    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    const output = await service.execute({
      name: "grep",
      pattern: "needle",
      glob: "src/**/*.ts",
    });

    assertTextToolOutput(output);
    const parsed = JSON.parse(output) as {
      mode: string;
      matches: Array<{ file: string; line: number; text: string; kind: string }>;
    };
    assert.equal(parsed.mode, "content");
    assert.deepEqual(parsed.matches, [
      { file: "src/app.ts", line: 1, text: "needle here", kind: "match" },
    ]);
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("grep rejects glob patterns that escape the workspace", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-search-glob-escape-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");

  try {
    await mkdir(spiritDataDir, { recursive: true });

    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    await assert.rejects(
      () =>
        service.execute({
          name: "grep",
          pattern: "needle",
          glob: "../**/*.ts",
        }),
      /glob pattern must not escape the workspace/u,
    );
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("requestFromFunctionCall rejects an unknown grep output mode", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-search-bad-mode-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");

  try {
    await mkdir(spiritDataDir, { recursive: true });

    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    await assert.rejects(
      () => service.requestFromFunctionCall("grep", '{"pattern":"needle","output_mode":"json"}'),
      /output_mode must be one of/u,
    );
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("glob returns matching workspace files for a glob pattern", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-glob-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");

  try {
    await mkdir(join(workspaceRoot, "src", "nested"), { recursive: true });
    await mkdir(spiritDataDir, { recursive: true });
    await writeFile(join(workspaceRoot, "src", "app.ts"), "export const app = 1;\n");
    await writeFile(join(workspaceRoot, "src", "nested", "util.ts"), "export const util = 1;\n");
    await writeFile(join(workspaceRoot, "src", "nested", "note.md"), "# note\n");

    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    const output = await service.execute({
      name: "glob",
      pattern: "src/**/*.ts",
    });

    assertTextToolOutput(output);
    assert.deepEqual(JSON.parse(output), {
      pattern: "src/**/*.ts",
      matches: ["src/app.ts", "src/nested/util.ts"],
      count: 2,
    });
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("glob skips files matched by .gitignore including dist directories", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-glob-gitignore-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");

  try {
    await mkdir(join(workspaceRoot, "src"), { recursive: true });
    await mkdir(join(workspaceRoot, "packages", "tools", "dist"), { recursive: true });
    await mkdir(join(workspaceRoot, "apps", "desktop", "dist-electron"), { recursive: true });
    await writeFile(join(workspaceRoot, ".gitignore"), "**/dist/\n**/dist-electron/\n", "utf8");
    await writeFile(join(workspaceRoot, "src", "app.ts"), "export const app = 1;\n");
    await writeFile(
      join(workspaceRoot, "packages", "tools", "dist", "index.js"),
      "module.exports = {};\n",
    );
    await writeFile(
      join(workspaceRoot, "apps", "desktop", "dist-electron", "main.js"),
      "module.exports = {};\n",
    );

    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    const output = await service.execute({
      name: "glob",
      pattern: "**/*",
    });

    assertTextToolOutput(output);
    const parsed = JSON.parse(output) as { matches: string[] };
    assert.ok(parsed.matches.includes("src/app.ts"));
    assert.ok(!parsed.matches.some((entry) => entry.includes("packages/tools/dist/")));
    assert.ok(!parsed.matches.some((entry) => entry.includes("apps/desktop/dist-electron/")));
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("glob rejects patterns that escape the workspace", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-glob-escape-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");

  try {
    await mkdir(spiritDataDir, { recursive: true });

    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    await assert.rejects(
      () =>
        service.execute({
          name: "glob",
          pattern: "../**/*.ts",
        }),
      /glob pattern must not escape the workspace/u,
    );
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("abortShell terminates a running shell by toolCallId", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-abort-shell-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");

  try {
    await mkdir(spiritDataDir, { recursive: true });

    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    const request = service.attachRequestMetadata!(
      {
        name: "shell",
        command: "sleep 30",
        reason: "test abort",
      },
      { toolCallId: "call_sleep_30", toolName: "shell" },
    );

    const executePromise = service.execute(request);
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });

    assert.equal(service.abortShell("call_sleep_30"), true);
    assert.equal(service.abortShell("call_sleep_30"), false);
    assert.equal(service.abortShell("unknown-id"), false);

    const output = await executePromise;
    assertHostToolExecutionOutput(output);
    const parsed = JSON.parse(output.summaryText) as { exitCode: number | null };
    assert.equal(parsed.exitCode, null);
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("authorize allows shell commands under bypass-approval approval level", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-auth-full-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");

  try {
    await mkdir(spiritDataDir, { recursive: true });

    const service = new NodeHostToolService(
      { workspaceRoot, spiritDataDir },
      { getApprovalLevel: () => "bypass-approval" },
    );
    const decision = await service.authorize({
      name: "shell",
      command: "echo hello",
      reason: "test",
    });

    assert.deepEqual(decision, { kind: "allowed" });
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("authorize still requires ask_questions under bypass-approval approval level", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-auth-questions-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");

  try {
    await mkdir(spiritDataDir, { recursive: true });

    const service = new NodeHostToolService(
      { workspaceRoot, spiritDataDir },
      { getApprovalLevel: () => "bypass-approval" },
    );
    const decision = await service.authorize({
      name: "ask_questions",
      questions: [
        {
          id: "q1",
          title: "Choose one",
          allowMultiple: false,
          options: [{ id: "a", label: "A" }],
        },
      ],
    });

    assert.equal(decision.kind, "need-questions");
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("authorize never folds a shell deny under bypass-approval or userInitiated", async () => {
  const { workspaceRoot, spiritDataDir } = await createPermissionTestDirs();

  try {
    await writePermissionConfig(spiritDataDir, { shell: { "rm -rf *": "deny" } });

    const bypassService = new NodeHostToolService(
      { workspaceRoot, spiritDataDir },
      { getApprovalLevel: () => "bypass-approval" },
    );
    const bypassDecision = await bypassService.authorize({
      name: "shell",
      command: "rm -rf build-output",
      reason: "test",
    });
    assert.equal(bypassDecision.kind, "denied");

    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    const userRequest = service.attachRequestMetadata!(
      { name: "shell", command: "rm -rf build-output", reason: "manual" },
      { userInitiated: true },
    );
    const userDecision = await service.authorize(userRequest);
    assert.equal(userDecision.kind, "denied");
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("authorize folds shell ask to allow for user-initiated commands", async () => {
  const { workspaceRoot, spiritDataDir } = await createPermissionTestDirs();

  try {
    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    const request = service.attachRequestMetadata!(
      { name: "shell", command: "echo hello", reason: "manual" },
      { userInitiated: true },
    );
    const decision = await service.authorize(request);

    assert.deepEqual(decision, { kind: "allowed" });
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("rememberApproval with session scope allows the exact shell command but never a deny", async () => {
  const { workspaceRoot, spiritDataDir } = await createPermissionTestDirs();

  try {
    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    await service.rememberApproval({ kind: "shell", command: "npm test" }, "session");

    const remembered = await service.authorize({
      name: "shell",
      command: "npm test",
      reason: "test",
    });
    assert.deepEqual(remembered, { kind: "allowed" });

    const other = await service.authorize({
      name: "shell",
      command: "npm run build",
      reason: "test",
    });
    assert.equal(other.kind, "need-approval");

    await writePermissionConfig(spiritDataDir, { shell: { "npm test": "deny" } });
    const denied = await service.authorize({
      name: "shell",
      command: "npm test",
      reason: "test",
    });
    assert.equal(denied.kind, "denied");
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("authorize allows workspace-internal reads without rules via the location fallback", async () => {
  const { workspaceRoot, spiritDataDir } = await createPermissionTestDirs();

  try {
    await mkdir(join(workspaceRoot, "docs"), { recursive: true });
    const notePath = join(workspaceRoot, "docs", "note.txt");
    await writeFile(notePath, "hello\n");

    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    const decision = await service.authorize({ name: "read_file", path: notePath });

    assert.deepEqual(decision, { kind: "allowed" });
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("authorize asks for external reads without rules and folds the ask under bypass-approval", async () => {
  const { workspaceRoot, spiritDataDir } = await createPermissionTestDirs();
  const externalRoot = await createCanonicalTempDir("spirit-host-tools-external-");

  try {
    const externalPath = join(externalRoot, "note.txt");
    await writeFile(externalPath, "hello\n");
    const canonical = await realpath(externalPath);

    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    const decision = await service.authorize({ name: "read_file", path: externalPath });
    assert.ok(decision.kind === "need-approval");
    assert.deepEqual(decision.rememberTarget, { kind: "read_file", path: canonical });

    const bypassService = new NodeHostToolService(
      { workspaceRoot, spiritDataDir },
      { getApprovalLevel: () => "bypass-approval" },
    );
    const bypassDecision = await bypassService.authorize({
      name: "read_file",
      path: externalPath,
    });
    assert.deepEqual(bypassDecision, { kind: "allowed" });
  } finally {
    await rm(externalRoot, { recursive: true, force: true });
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("rememberApproval with session scope allows an external read path", async () => {
  const { workspaceRoot, spiritDataDir } = await createPermissionTestDirs();
  const externalRoot = await createCanonicalTempDir("spirit-host-tools-external-");

  try {
    const externalPath = join(externalRoot, "note.txt");
    await writeFile(externalPath, "hello\n");
    const canonical = await realpath(externalPath);

    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    const before = await service.authorize({ name: "read_file", path: externalPath });
    assert.equal(before.kind, "need-approval");

    await service.rememberApproval({ kind: "read_file", path: canonical }, "session");
    const after = await service.authorize({ name: "read_file", path: externalPath });
    assert.deepEqual(after, { kind: "allowed" });
  } finally {
    await rm(externalRoot, { recursive: true, force: true });
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("rememberApproval with config scope writes an exact allow rule into config.json", async () => {
  const { workspaceRoot, spiritDataDir } = await createPermissionTestDirs();

  try {
    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    await service.rememberApproval({ kind: "shell", command: "npm test" }, "config");
    await service.rememberApproval({ kind: "read_file", path: "/etc/hosts" }, "config");

    const written = JSON.parse(await readFile(configFilePath(spiritDataDir), "utf8")) as {
      permission: { shell: Record<string, string>; read_file: Record<string, string> };
    };
    assert.equal(written.permission.shell["npm test"], "allow");
    assert.equal(written.permission.read_file["/etc/hosts"], "allow");

    const fresh = loadPermissionConfig(spiritDataDir);
    assert.deepEqual(fresh.config.shell, { "npm test": "allow" });
    assert.deepEqual(fresh.config.read_file, { "/etc/hosts": "allow" });

    const freshService = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    const decision = await freshService.authorize({
      name: "shell",
      command: "npm test",
      reason: "test",
    });
    assert.deepEqual(decision, { kind: "allowed" });
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

function assertHostToolExecutionOutput(
  output: HostToolExecutionOutput | string,
): asserts output is HostToolExecutionOutput {
  assert.notEqual(typeof output, "string");
}

test("apply_patch create attaches the exact before/after pair to hostUi", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-apply-patch-create-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");

  try {
    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    const output = await service.execute({
      name: "apply_patch",
      operation: { type: "create_file", path: "new.txt", diff: "+one\n+two\n*** End Patch" },
    });
    assertHostToolExecutionOutput(output);
    assert.deepEqual(output.hostUi?.fileChangeDiff, {
      path: "new.txt",
      before: "",
      after: "one\ntwo",
    });
    assert.equal(await readFile(join(workspaceRoot, "new.txt"), "utf8"), "one\ntwo");
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("apply_patch update attaches the real before/after pair to hostUi", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-apply-patch-update-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");

  try {
    await writeFile(join(workspaceRoot, "scratch.log"), "alpha\nbeta\n", "utf8");
    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    const output = await service.execute({
      name: "apply_patch",
      operation: {
        type: "update_file",
        path: "scratch.log",
        diff: "@@ \n alpha\n-beta\n+BETA\n*** End Patch",
      },
    });
    assertHostToolExecutionOutput(output);
    assert.deepEqual(output.hostUi?.fileChangeDiff, {
      path: "scratch.log",
      before: "alpha\nbeta\n",
      after: "alpha\nBETA\n",
    });
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("apply_patch reports whole-file code point counts in both output and rewind history", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-patch-count-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");
  const requests: Array<{ oldChars?: number; newChars?: number }> = [];
  const service = new NodeHostToolService(
    { workspaceRoot, spiritDataDir },
    {
      fileChangeObserver: {
        recordFileChange: ({ request }) => {
          requests.push(request);
        },
      },
    },
  );
  try {
    await writeFile(join(workspaceRoot, "note.txt"), "base\nold\n");
    const output = await service.execute({
      name: "apply_patch",
      operation: {
        type: "update_file",
        path: "note.txt",
        diff: "@@ \n-old\n+e\u0301😀🎉\ud800x\udc00\n*** End Patch",
      },
    });
    assertHostToolExecutionOutput(output);
    const summary = JSON.parse(output.summaryText);
    assert.equal(summary.oldChars, 9);
    // The combining mark and each unpaired surrogate count separately.
    assert.equal(summary.newChars, 13);
    assert.equal(requests[0]?.oldChars, summary.oldChars);
    assert.equal(requests[0]?.newChars, summary.newChars);
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("apply_patch delete attaches the doomed content to hostUi", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-apply-patch-delete-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");

  try {
    await writeFile(join(workspaceRoot, "scratch.log"), "doomed\ncontent\n", "utf8");
    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    const output = await service.execute({
      name: "apply_patch",
      operation: { type: "delete_file", path: "scratch.log" },
    });
    assertHostToolExecutionOutput(output);
    assert.deepEqual(output.hostUi?.fileChangeDiff, {
      path: "scratch.log",
      before: "doomed\ncontent\n",
      after: "",
    });
    assert.equal(existsSync(join(workspaceRoot, "scratch.log")), false);
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("apply_patch drops the fileChangeDiff payload when a side exceeds the budget", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-apply-patch-oversize-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");

  try {
    const huge = `x\n${"x".repeat(APPROVAL_FILE_PREVIEW_MAX_BYTES)}`;
    await writeFile(join(workspaceRoot, "huge.log"), huge, "utf8");
    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    const output = await service.execute({
      name: "apply_patch",
      operation: {
        type: "update_file",
        path: "huge.log",
        diff: "@@ \n-x\n+y\n*** End Patch",
      },
    });
    assertHostToolExecutionOutput(output);
    assert.equal(output.hostUi?.fileChangeDiff, undefined);
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("read_file returns the full file by default when limit is omitted, and enforces the safety byte cap on huge files", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-read-full-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");

  try {
    await mkdir(spiritDataDir, { recursive: true });
    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });

    // A 2,500-line file must be returned completely when `limit` is omitted.
    const lines2500 = Array.from({ length: 2500 }, (_, i) => `line-${i + 1}`);
    const mediumPath = join(workspaceRoot, "medium.txt");
    await writeFile(mediumPath, lines2500.join("\n"), "utf8");

    const mediumOutput = await service.execute({
      name: "read_file",
      path: mediumPath,
    });
    assertHostToolExecutionOutput(mediumOutput);
    const parsedMedium = JSON.parse(mediumOutput.summaryText) as {
      kind: string;
      startLine: number;
      endLine: number;
      totalLines: number;
      truncated: boolean;
      content: string;
    };
    assert.equal(parsedMedium.kind, "text");
    assert.equal(parsedMedium.startLine, 1);
    assert.equal(parsedMedium.endLine, 2500);
    assert.equal(parsedMedium.totalLines, 2500);
    assert.equal(parsedMedium.truncated, false);
    assert.equal(parsedMedium.content, lines2500.join("\n"));

    // A >2 MiB file is capped cleanly on a line boundary with truncated: true, and continues cleanly from endLine + 1.
    const bigLine = "x".repeat(1024);
    const bigLines = Array.from({ length: 2300 }, (_, i) => `${i + 1}:${bigLine}`);
    const bigPath = join(workspaceRoot, "big.log");
    await writeFile(bigPath, bigLines.join("\n"), "utf8");

    const firstChunk = await service.execute({
      name: "read_file",
      path: bigPath,
    });
    assertHostToolExecutionOutput(firstChunk);
    const parsedFirst = JSON.parse(firstChunk.summaryText) as {
      startLine: number;
      endLine: number;
      totalLines: number;
      truncated: boolean;
      content: string;
    };
    assert.equal(parsedFirst.startLine, 1);
    assert.equal(parsedFirst.totalLines, 2300);
    assert.equal(parsedFirst.truncated, true);
    assert.ok(parsedFirst.endLine < 2300);
    assert.ok(Buffer.byteLength(parsedFirst.content, "utf8") <= 2 * 1024 * 1024);

    const secondChunk = await service.execute({
      name: "read_file",
      path: bigPath,
      offset: parsedFirst.endLine + 1,
    });
    assertHostToolExecutionOutput(secondChunk);
    const parsedSecond = JSON.parse(secondChunk.summaryText) as {
      startLine: number;
      endLine: number;
      totalLines: number;
      truncated: boolean;
    };
    assert.equal(parsedSecond.startLine, parsedFirst.endLine + 1);
    assert.equal(parsedSecond.endLine, 2300);
    assert.equal(parsedSecond.truncated, false);
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

/**
 * mkdtemp + realpath: authorize realpath()s read targets, and on macOS
 * tmpdir() is a /var symlink, so canonical paths would otherwise escape the
 * workspace root in relative-pattern and location-fallback checks.
 */
async function createCanonicalTempDir(prefix: string): Promise<string> {
  return realpath(await mkdtemp(join(tmpdir(), prefix)));
}

async function createPermissionTestDirs(): Promise<{
  workspaceRoot: string;
  spiritDataDir: string;
}> {
  const workspaceRoot = await createCanonicalTempDir("spirit-host-tools-perm-");
  const spiritDataDir = join(workspaceRoot, ".spirit-data");
  await mkdir(spiritDataDir, { recursive: true });
  return { workspaceRoot, spiritDataDir };
}

async function writePermissionConfig(
  spiritDataDir: string,
  permission: Record<string, unknown>,
): Promise<void> {
  await writeFile(
    configFilePath(spiritDataDir),
    `${JSON.stringify(
      {
        schemaVersion: SPIRIT_CONFIG_SCHEMA_VERSION,
        providers: [],
        activeModel: { providerId: "", name: "" },
        permission,
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
}

function assertTextToolOutput(output: HostToolExecutionOutput | string): asserts output is string {
  assert.equal(typeof output, "string");
}

test("files downloaded by Desktop web views are readable without approval", async () => {
  const { workspaceRoot, spiritDataDir } = await createPermissionTestDirs();
  try {
    const download = join(spiritDataDir, "web-view-downloads", "view-1", "d1", "report.csv");
    await mkdir(dirname(download), { recursive: true });
    await writeFile(download, "a,b\n");
    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    assert.deepEqual(await service.authorize({ name: "read_file", path: download }), {
      kind: "allowed",
    });
    assert.equal(
      (await service.authorizeReadFilePath(download)).canonicalPath,
      await realpath(download),
    );
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("edit_file writes $ replacement patterns verbatim without String.prototype.replace expansion", async () => {
  const { workspaceRoot, spiritDataDir } = await createPermissionTestDirs();
  try {
    const target = join(workspaceRoot, "dollar.ts");
    await writeFile(target, "const value = PLACEHOLDER;\nconst tail = 1;\n", "utf8");
    const replacement = "cost=$$ match=$& before=$` after=$' group=$1";

    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    await service.execute({
      name: "edit_file",
      path: target,
      old_text: "PLACEHOLDER",
      new_text: replacement,
    });

    assert.equal(
      await readFile(target, "utf8"),
      `const value = ${replacement};\nconst tail = 1;\n`,
    );
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("grep and glob enforce permission.read_file deny rules and handle symlinked workspace roots and ..-prefixed names", async () => {
  const base = await createCanonicalTempDir("spirit-host-tools-grep-deny-");
  const realWorkspace = join(base, "real-ws");
  const linkWorkspace = join(base, "link-ws");
  const spiritDataDir = join(base, ".spirit-data");

  try {
    await mkdir(realWorkspace, { recursive: true });
    await mkdir(spiritDataDir, { recursive: true });
    await symlink(realWorkspace, linkWorkspace, process.platform === "win32" ? "junction" : "dir");

    await writeFile(join(realWorkspace, ".env"), "API_KEY=secret-env-value\n", "utf8");
    await writeFile(join(realWorkspace, ".gitignore"), ".env\n", "utf8");
    await writeFile(join(realWorkspace, "..secret"), "API_KEY=secret-doubledot-value\n", "utf8");
    await writeFile(join(realWorkspace, "ask.txt"), "API_KEY=ask-only-value\n", "utf8");
    await writeFile(join(realWorkspace, "public.txt"), "API_KEY=public-value\n", "utf8");

    await writePermissionConfig(spiritDataDir, {
      read_file: {
        ".env": "deny",
        "..secret": "deny",
        "ask.txt": "ask",
      },
    });

    const service = new NodeHostToolService({
      workspaceRoot: linkWorkspace,
      spiritDataDir,
    });

    // Relative deny rules must still apply when workspaceRoot is a symlink (e.g. macOS /var -> /private/var).
    const readEnv = await service.authorize({
      name: "read_file",
      path: join(linkWorkspace, ".env"),
    });
    assert.equal(readEnv.kind, "denied");

    // Workspace entries starting with `..` (like `..secret`) are inside the workspace, not parent escapes.
    const readDoubleDot = await service.authorize({
      name: "read_file",
      path: join(linkWorkspace, "..secret"),
    });
    assert.equal(readDoubleDot.kind, "denied");

    // grep must exclude denied files (even with includeIgnored) and unapproved explicit ask files.
    const grepOutput = await service.execute({
      name: "grep",
      pattern: "API_KEY",
      includeIgnored: true,
    });
    assertTextToolOutput(grepOutput);
    const parsedGrep = JSON.parse(grepOutput) as {
      matches: Array<{ file: string; text: string }>;
    };
    assert.deepEqual(
      parsedGrep.matches.map((entry) => entry.file),
      ["public.txt"],
    );

    // glob must exclude denied files while keeping non-denied files visible.
    const globOutput = await service.execute({ name: "glob", pattern: "*" });
    assertTextToolOutput(globOutput);
    const parsedGlob = JSON.parse(globOutput) as { matches: string[]; count: number };
    assert.equal(parsedGlob.matches.includes(".env"), false);
    assert.equal(parsedGlob.matches.includes("..secret"), false);
    assert.equal(parsedGlob.matches.includes("public.txt"), true);
    assert.equal(parsedGlob.matches.includes("ask.txt"), true);
    assert.equal(parsedGlob.count, parsedGlob.matches.length);

    // Under bypass-approval, explicit ask rules fold to allow, but deny rules remain enforced.
    const bypassService = new NodeHostToolService(
      { workspaceRoot: linkWorkspace, spiritDataDir },
      { getApprovalLevel: () => "bypass-approval" },
    );
    assert.equal(
      (await bypassService.authorize({ name: "read_file", path: join(linkWorkspace, ".env") }))
        .kind,
      "denied",
    );
    const bypassGrep = await bypassService.execute({
      name: "grep",
      pattern: "API_KEY",
      includeIgnored: true,
    });
    assertTextToolOutput(bypassGrep);
    const parsedBypassGrep = JSON.parse(bypassGrep) as {
      matches: Array<{ file: string }>;
    };
    assert.deepEqual(parsedBypassGrep.matches.map((entry) => entry.file).sort(), [
      "ask.txt",
      "public.txt",
    ]);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test("authorize and write tools protect spiritDataDir config, trust, and state files under bypass-approval", async () => {
  const { workspaceRoot, spiritDataDir } = await createPermissionTestDirs();
  try {
    await writePermissionConfig(spiritDataDir, {
      shell: { "rm -rf *": "deny" },
    });
    const cfgPath = configFilePath(spiritDataDir);
    const trustPath = join(spiritDataDir, "workspace-capability-trust.json");
    const hooksPath = join(spiritDataDir, "hooks.json");
    const mcpPath = join(spiritDataDir, "mcp.json");
    const sessionsDbPath = join(spiritDataDir, "sessions.db");

    const bypassService = new NodeHostToolService(
      { workspaceRoot, spiritDataDir },
      { getApprovalLevel: () => "bypass-approval" },
    );
    const defaultService = new NodeHostToolService({ workspaceRoot, spiritDataDir });

    // Host-managed config, trust, and session storage files are always denied regardless of approval level.
    for (const service of [defaultService, bypassService]) {
      assert.equal(
        (
          await service.authorize({
            name: "edit_file",
            path: cfgPath,
            old_text: "deny",
            new_text: "allow",
          })
        ).kind,
        "denied",
      );
      assert.equal(
        (
          await service.authorize({
            name: "create_file",
            path: trustPath,
            content: "{}",
          })
        ).kind,
        "denied",
      );
      assert.equal(
        (
          await service.authorize({
            name: "delete_file",
            path: sessionsDbPath,
          })
        ).kind,
        "denied",
      );
      assert.equal(
        (
          await service.authorize({
            name: "apply_patch",
            operation: { type: "update_file", path: cfgPath, diff: "@@\n-deny\n+allow\n" },
          })
        ).kind,
        "denied",
      );
    }

    // Direct execution also rejects host-managed config/trust writes even if authorize() is bypassed.
    await assert.rejects(
      () =>
        bypassService.execute({
          name: "edit_file",
          path: cfgPath,
          old_text: "deny",
          new_text: "allow",
        }),
      /managed by the host/u,
    );
    await assert.rejects(
      () =>
        bypassService.execute({
          name: "create_file",
          path: trustPath,
          content: "{}",
        }),
      /managed by the host/u,
    );

    // Other spiritDataDir files (hooks.json, mcp.json, etc.) are denied under bypass-approval
    // while still prompting for explicit user approval under default mode.
    assert.equal(
      (await bypassService.authorize({ name: "create_file", path: hooksPath, content: "{}" })).kind,
      "denied",
    );
    assert.equal(
      (await bypassService.authorize({ name: "create_file", path: mcpPath, content: "{}" })).kind,
      "denied",
    );
    assert.equal(
      (await defaultService.authorize({ name: "create_file", path: hooksPath, content: "{}" }))
        .kind,
      "need-approval",
    );

    // Dangling symlinks inside the workspace pointing into spiritDataDir must also be caught.
    if (process.platform !== "win32") {
      const danglingLink = join(workspaceRoot, "link-to-hooks.json");
      await symlink(hooksPath, danglingLink);
      assert.equal(
        (await bypassService.authorize({ name: "create_file", path: danglingLink, content: "{}" }))
          .kind,
        "denied",
      );
    }
    assert.equal(
      (
        await bypassService.authorize({
          name: "create_file",
          path: join(spiritDataDir, "notes", "private.md"),
          content: "hello",
        })
      ).kind,
      "denied",
    );
    assert.deepEqual(
      await bypassService.authorize({
        name: "create_file",
        path: join(workspaceRoot, "note.txt"),
        content: "hello",
      }),
      { kind: "allowed" },
    );
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("glob handles nested .gitignore negation, hidden files, default-ignored dirs, braces, and extglob fallback", async () => {
  const { workspaceRoot, spiritDataDir } = await createPermissionTestDirs();
  try {
    await mkdir(join(workspaceRoot, "src", "nested"), { recursive: true });
    await mkdir(join(workspaceRoot, ".github", "workflows"), { recursive: true });
    await mkdir(join(workspaceRoot, "dist"), { recursive: true });
    await mkdir(join(workspaceRoot, "node_modules", "pkg"), { recursive: true });
    await mkdir(join(workspaceRoot, "target", "debug"), { recursive: true });
    await mkdir(join(workspaceRoot, ".git", "objects"), { recursive: true });

    await writeFile(join(workspaceRoot, ".gitignore"), "dist/\n*.log\n!keep.log\n", "utf8");
    await writeFile(join(workspaceRoot, "src", ".gitignore"), "ignored.ts\n", "utf8");
    await writeFile(join(workspaceRoot, "root.ts"), "export {};\n", "utf8");
    await writeFile(join(workspaceRoot, "drop.log"), "drop\n", "utf8");
    await writeFile(join(workspaceRoot, "keep.log"), "keep\n", "utf8");
    await writeFile(join(workspaceRoot, ".env"), "KEY=1\n", "utf8");
    await writeFile(join(workspaceRoot, "src", "app.ts"), "export {};\n", "utf8");
    await writeFile(join(workspaceRoot, "src", "ignored.ts"), "export {};\n", "utf8");
    await writeFile(join(workspaceRoot, "src", "nested", "util.ts"), "export {};\n", "utf8");
    await writeFile(join(workspaceRoot, ".github", "workflows", "ci.yml"), "name: ci\n", "utf8");
    await writeFile(join(workspaceRoot, "dist", "out.ts"), "export {};\n", "utf8");
    await writeFile(join(workspaceRoot, "node_modules", "pkg", "index.ts"), "export {};\n", "utf8");
    await writeFile(join(workspaceRoot, "target", "debug", "app.ts"), "export {};\n", "utf8");
    await mkdir(join(workspaceRoot, "docs"), { recursive: true });
    await writeFile(join(workspaceRoot, "docs", "target"), "regular file named target\n", "utf8");
    await writeFile(join(workspaceRoot, ".git", "objects", "x.ts"), "export {};\n", "utf8");

    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });

    const tsAll = await service.execute({ name: "glob", pattern: "**/*.ts" });
    assertTextToolOutput(tsAll);
    assert.deepEqual(JSON.parse(tsAll).matches, ["root.ts", "src/app.ts", "src/nested/util.ts"]);

    // Regular files literally named `target` are not excluded (only `target/` directories are).
    const regularTargetFile = await service.execute({ name: "glob", pattern: "docs/*" });
    assertTextToolOutput(regularTargetFile);
    assert.deepEqual(JSON.parse(regularTargetFile).matches, ["docs/target"]);

    // Top-level `*` must not match files in subdirectories, while matching dotfiles and unignored files.
    const topLevel = await service.execute({ name: "glob", pattern: "*" });
    assertTextToolOutput(topLevel);
    const topMatches = (JSON.parse(topLevel) as { matches: string[] }).matches;
    assert.equal(topMatches.includes(".env"), true);
    assert.equal(topMatches.includes("keep.log"), true);
    assert.equal(topMatches.includes("root.ts"), true);
    assert.equal(topMatches.includes("drop.log"), false);
    assert.equal(topMatches.includes("src/app.ts"), false);

    // Braces across directories + hidden directory match.
    const braced = await service.execute({
      name: "glob",
      pattern: "{src/{app,nested/*}.ts,.github/**/*.yml}",
    });
    assertTextToolOutput(braced);
    assert.deepEqual(JSON.parse(braced).matches, [
      ".github/workflows/ci.yml",
      "src/app.ts",
      "src/nested/util.ts",
    ]);

    // Extglob (including post-brace extglobs) falls back cleanly to JS glob while honoring .gitignore.
    const extglob = await service.execute({
      name: "glob",
      pattern: "src/+(app|ignored).ts",
    });
    assertTextToolOutput(extglob);
    assert.deepEqual(JSON.parse(extglob).matches, ["src/app.ts"]);

    const bracedExtglob = await service.execute({
      name: "glob",
      pattern: "src/{*,+}(app|ignored).ts",
    });
    assertTextToolOutput(bracedExtglob);
    assert.deepEqual(JSON.parse(bracedExtglob).matches, ["src/app.ts"]);

    // Character-class ranges spanning `/` (ASCII 47) must never match across path separators.
    await mkdir(join(workspaceRoot, "x", "a"), { recursive: true });
    await writeFile(join(workspaceRoot, "x", "a", "b.ts"), "export {};\n", "utf8");
    await writeFile(join(workspaceRoot, "x", "a0b.ts"), "export {};\n", "utf8");
    const slashRange = await service.execute({
      name: "glob",
      pattern: "**/a[.-0]b.ts",
    });
    assertTextToolOutput(slashRange);
    assert.deepEqual(JSON.parse(slashRange).matches, ["x/a0b.ts"]);

    // Globstar components must still match paths containing line terminators on POSIX.
    if (process.platform !== "win32") {
      const nlDir = join(workspaceRoot, "line\nbreak");
      await mkdir(nlDir, { recursive: true });
      await writeFile(join(nlDir, "nl.ts"), "export {};\n", "utf8");
      const nlGlob = await service.execute({
        name: "glob",
        pattern: "**/*.ts",
      });
      assertTextToolOutput(nlGlob);
      assert.equal(
        (JSON.parse(nlGlob) as { matches: string[] }).matches.includes("line\nbreak/nl.ts"),
        true,
      );
    }
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("glob excludes .git worktree files, ignores RIPGREP_CONFIG_PATH, and skips symlinks consistently", async () => {
  const { workspaceRoot, spiritDataDir } = await createPermissionTestDirs();
  try {
    await writeFile(join(workspaceRoot, ".git"), "gitdir: /tmp/fake-gitdir\n", "utf8");
    await writeFile(join(workspaceRoot, ".gitignore"), "ignored.ts\n", "utf8");
    await writeFile(join(workspaceRoot, "ignored.ts"), "export {};\n", "utf8");
    await writeFile(join(workspaceRoot, "app.ts"), "export {};\n", "utf8");
    if (process.platform !== "win32") {
      await symlink(join(workspaceRoot, "app.ts"), join(workspaceRoot, "link-app.ts"));
    }

    const rgConfigPath = join(workspaceRoot, "user-rg-config");
    await writeFile(rgConfigPath, "--no-ignore\n--follow\n", "utf8");
    const prevConfig = process.env.RIPGREP_CONFIG_PATH;
    process.env.RIPGREP_CONFIG_PATH = rgConfigPath;
    try {
      const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });

      const allTop = await service.execute({ name: "glob", pattern: "*" });
      assertTextToolOutput(allTop);
      const topMatches = (JSON.parse(allTop) as { matches: string[] }).matches;
      assert.equal(topMatches.includes(".git"), false);
      assert.equal(topMatches.includes("ignored.ts"), false);
      assert.equal(topMatches.includes("link-app.ts"), false);
      assert.equal(topMatches.includes("app.ts"), true);

      // Exotic extglob fallback skips symlinks identically to the ripgrep fast path.
      const extFallback = await service.execute({
        name: "glob",
        pattern: "+(app|link-app|ignored).ts",
      });
      assertTextToolOutput(extFallback);
      assert.deepEqual(JSON.parse(extFallback).matches, ["app.ts"]);
    } finally {
      if (prevConfig === undefined) {
        delete process.env.RIPGREP_CONFIG_PATH;
      } else {
        process.env.RIPGREP_CONFIG_PATH = prevConfig;
      }
    }
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("grep files_with_matches and count_matches enforce deny, ask, and session-approved exclusions", async () => {
  const { workspaceRoot, spiritDataDir } = await createPermissionTestDirs();
  try {
    await writeFile(join(workspaceRoot, "public.ts"), "TOKEN a TOKEN\nTOKEN\n", "utf8");
    await writeFile(join(workspaceRoot, "ask-file.ts"), "TOKEN ask\n", "utf8");
    await writeFile(join(workspaceRoot, "denied.ts"), "TOKEN secret\n", "utf8");
    await writePermissionConfig(spiritDataDir, {
      read_file: {
        "denied.ts": "deny",
        "ask-file.ts": "ask",
      },
    });

    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });

    const filesBefore = await service.execute({
      name: "grep",
      pattern: "TOKEN",
      outputMode: "files_with_matches",
    });
    assertTextToolOutput(filesBefore);
    assert.deepEqual(JSON.parse(filesBefore), {
      mode: "files_with_matches",
      files: ["public.ts"],
      totalFiles: 1,
      offset: 0,
      truncated: false,
    });

    const countsBefore = await service.execute({
      name: "grep",
      pattern: "TOKEN",
      outputMode: "count_matches",
    });
    assertTextToolOutput(countsBefore);
    assert.deepEqual(JSON.parse(countsBefore), {
      mode: "count_matches",
      counts: [{ file: "public.ts", count: 2 }],
      totalFiles: 1,
      offset: 0,
      truncated: false,
    });

    // Session approval unblocks explicit ask-file.ts while denied.ts remains excluded.
    await service.rememberApproval(
      { kind: "read_file", path: await realpath(join(workspaceRoot, "ask-file.ts")) },
      "session",
    );
    const filesAfter = await service.execute({
      name: "grep",
      pattern: "TOKEN",
      outputMode: "files_with_matches",
    });
    assertTextToolOutput(filesAfter);
    const parsedAfter = JSON.parse(filesAfter) as { files: string[]; totalFiles: number };
    assert.deepEqual([...parsedAfter.files].sort(), ["ask-file.ts", "public.ts"]);
    assert.equal(parsedAfter.totalFiles, 2);
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("read_file exclusion predicate blocks symlink and dangling-symlink escapes under restrictFilesystemToWorkspace", async () => {
  if (process.platform === "win32") {
    return;
  }
  const base = await createCanonicalTempDir("spirit-host-tools-symlink-excl-");
  const workspaceRoot = join(base, "ws");
  const outsideDir = join(base, "outside");
  const spiritDataDir = join(base, ".spirit-data");
  try {
    await mkdir(join(workspaceRoot, "sub"), { recursive: true });
    await mkdir(outsideDir, { recursive: true });
    await mkdir(spiritDataDir, { recursive: true });

    const insideFile = join(workspaceRoot, "sub", "ok.ts");
    const outsideFile = join(outsideDir, "secret.ts");
    await writeFile(insideFile, "SECRET_MARKER\n", "utf8");
    await writeFile(outsideFile, "SECRET_MARKER\n", "utf8");

    await symlink(outsideFile, join(workspaceRoot, "escape-file.ts"));
    await symlink(outsideDir, join(workspaceRoot, "escape-dir"));
    await symlink(join(outsideDir, "missing.ts"), join(workspaceRoot, "dangling-escape.ts"));
    await symlink(insideFile, join(workspaceRoot, "inside-alias.ts"));

    await writePermissionConfig(spiritDataDir, {
      read_file: {
        "inside-alias.ts": "deny",
      },
    });

    const controller = new ToolApprovalController({
      context: { workspaceRoot, spiritDataDir },
      workspaceRoot,
      spiritDataDir,
      threadId: undefined,
      restrictFilesystemToWorkspace: true,
      fileChangeObserver: undefined,
      getModelCompatibilityProfile: undefined,
      getApprovalLevel: undefined,
      webFetchLookup: undefined,
      webFetchImpl: undefined,
      toolDefinitionEnvironment: () => detectShellForTools(),
      requestMetadataFor: () => undefined,
    });

    const isExcluded = controller.createReadFileExclusionPredicate({ excludeExplicitAsk: true });
    assert.ok(isExcluded);
    assert.equal(isExcluded("sub/ok.ts"), false);
    assert.equal(isExcluded("escape-file.ts"), true);
    assert.equal(isExcluded("escape-dir/secret.ts"), true);
    assert.equal(isExcluded("dangling-escape.ts"), true);
    assert.equal(isExcluded("inside-alias.ts"), true);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test("ls classifies files, directories, and symlinks (including broken symlinks) cleanly", async () => {
  const { workspaceRoot, spiritDataDir } = await createPermissionTestDirs();
  try {
    await mkdir(join(workspaceRoot, "beta-dir"), { recursive: true });
    await mkdir(join(workspaceRoot, "alpha-dir"), { recursive: true });
    await writeFile(join(workspaceRoot, "z.txt"), "z\n", "utf8");
    await writeFile(join(workspaceRoot, "a.txt"), "a\n", "utf8");
    if (process.platform !== "win32") {
      await symlink(join(workspaceRoot, "a.txt"), join(workspaceRoot, "link-file.txt"));
      await symlink(join(workspaceRoot, "alpha-dir"), join(workspaceRoot, "link-dir"));
      await symlink(join(workspaceRoot, "does-not-exist"), join(workspaceRoot, "broken-link"));
    }

    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    const raw = await service.execute({ name: "ls", path: workspaceRoot });
    assertTextToolOutput(raw);
    const parsed = JSON.parse(raw) as {
      path: string;
      directories: string[];
      files: string[];
      skippedDirs: number;
      skippedSymlinks: number;
    };

    assert.equal(parsed.path, workspaceRoot);
    assert.deepEqual(parsed.directories, [
      join(workspaceRoot, ".spirit-data"),
      join(workspaceRoot, "alpha-dir"),
      join(workspaceRoot, "beta-dir"),
    ]);
    assert.deepEqual(parsed.files, [join(workspaceRoot, "a.txt"), join(workspaceRoot, "z.txt")]);
    assert.equal(parsed.skippedDirs, 0);
    assert.equal(parsed.skippedSymlinks, process.platform === "win32" ? 0 : 3);
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});
