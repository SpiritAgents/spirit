import { product } from "@spiritagent/product";
import { test } from "vitest";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";

import { NodeHostToolService, type HostToolExecutionOutput } from "./tools.js";
import { APPROVAL_FILE_PREVIEW_MAX_BYTES } from "@spiritagent/permissions/approval-file-preview";
import { SPIRIT_CONFIG_SCHEMA_VERSION } from "@spiritagent/config";
import { configFilePath } from "@spiritagent/config/credentials";
import { loadPermissionConfig } from "@spiritagent/permissions";

const execFileAsync = promisify(execFile);

const ONE_PIXEL_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Zp1cAAAAASUVORK5CYII=";

test("generate_image request parsing retains provider-neutral generation and edit options", async () => {
  const service = new NodeHostToolService({ workspaceRoot: "/tmp", spiritDataDir: "/tmp" });
  assert.deepEqual(
    await service.requestFromFunctionCall(
      "generate_image",
      JSON.stringify({
        prompt: "Edit the references",
        size: "1024x768",
        count: 2,
        output_format: "png",
        reasoning_strength: "high",
        response_format: "b64_json",
        reference_images: ["one.png", "two.webp"],
      }),
    ),
    {
      name: "generate_image",
      prompt: "Edit the references",
      size: "1024x768",
      count: 2,
      output_format: "png",
      reasoning_strength: "high",
      response_format: "b64_json",
      reference_images: ["one.png", "two.webp"],
    },
  );
});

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

test("read_file returns unsupported image text without image part when model blocks image input", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-image-blocked-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");
  const imagePath = join(workspaceRoot, "blocked.png");

  try {
    await mkdir(spiritDataDir, { recursive: true });
    await writeFile(imagePath, Buffer.from(ONE_PIXEL_PNG_BASE64, "base64"));

    const service = new NodeHostToolService(
      { workspaceRoot, spiritDataDir },
      {
        getModelCompatibilityProfile: () => ({
          hasExplicitCapabilities: true,
          capabilities: {},
        }),
      },
    );

    const output = await service.execute({
      name: "read_file",
      path: imagePath,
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

const MINIMAL_MP4_HEADER = Buffer.from([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d,
]);

test("read_file returns unsupported video text without video part when model blocks video input", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-video-blocked-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");
  const videoPath = join(workspaceRoot, "blocked.mp4");

  try {
    await mkdir(spiritDataDir, { recursive: true });
    await writeFile(videoPath, MINIMAL_MP4_HEADER);

    const service = new NodeHostToolService(
      { workspaceRoot, spiritDataDir },
      {
        getModelCompatibilityProfile: () => ({
          hasExplicitCapabilities: true,
          capabilities: {},
        }),
      },
    );

    const output = await service.execute({
      name: "read_file",
      path: videoPath,
    });
    assertHostToolExecutionOutput(output);
    assert.match(output.summaryText, /This model does not support video input/u);
    assert.equal(
      output.content.some((part) => part.type === "video"),
      false,
    );
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("read_file still returns video part when model explicitly supports video input", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-video-allowed-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");
  const videoPath = join(workspaceRoot, "allowed.mp4");

  try {
    await mkdir(spiritDataDir, { recursive: true });
    await writeFile(videoPath, MINIMAL_MP4_HEADER);

    const service = new NodeHostToolService(
      { workspaceRoot, spiritDataDir },
      {
        getModelCompatibilityProfile: () => ({
          hasExplicitCapabilities: true,
          capabilities: { videoInput: true },
        }),
      },
    );

    const output = await service.execute({
      name: "read_file",
      path: videoPath,
    });
    assertHostToolExecutionOutput(output);
    assert.match(output.summaryText, /Video file returned as video input/u);
    assert.equal(
      output.content.some((part) => part.type === "video"),
      true,
    );
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("read_file still returns image part when model explicitly supports image input", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-image-allowed-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");
  const imagePath = join(workspaceRoot, "allowed.png");

  try {
    await mkdir(spiritDataDir, { recursive: true });
    await writeFile(imagePath, Buffer.from(ONE_PIXEL_PNG_BASE64, "base64"));

    const service = new NodeHostToolService(
      { workspaceRoot, spiritDataDir },
      {
        getModelCompatibilityProfile: () => ({
          hasExplicitCapabilities: true,
          capabilities: { imageInput: true },
        }),
      },
    );

    const output = await service.execute({
      name: "read_file",
      path: imagePath,
    });
    assertHostToolExecutionOutput(output);
    assert.match(output.summaryText, /Image file returned as image input/u);
    assert.equal(
      output.content.some((part) => part.type === "image"),
      true,
    );
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

const ICO_HEADER = Buffer.from([0x00, 0x00, 0x01, 0x00, 0x01, 0x00]);

test("read_file returns image part for validated ico files", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-image-ico-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");
  const imagePath = join(workspaceRoot, "favicon.ico");

  try {
    await mkdir(spiritDataDir, { recursive: true });
    await writeFile(imagePath, ICO_HEADER);

    const service = new NodeHostToolService(
      { workspaceRoot, spiritDataDir },
      {
        getModelCompatibilityProfile: () => ({
          hasExplicitCapabilities: true,
          capabilities: { imageInput: true },
        }),
      },
    );

    const output = await service.execute({
      name: "read_file",
      path: imagePath,
    });
    assertHostToolExecutionOutput(output);
    const parsed = JSON.parse(output.summaryText) as {
      kind: string;
      mimeType: string;
      attached: boolean;
    };
    assert.equal(parsed.kind, "image");
    assert.equal(parsed.mimeType, "image/x-icon");
    assert.equal(parsed.attached, true);
    assert.equal(
      output.content.some((part) => part.type === "image"),
      true,
    );
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("web_fetch executes in background like shell", () => {
  const service = new NodeHostToolService(
    { workspaceRoot: "/tmp", spiritDataDir: "/tmp/.spirit-data" },
    { getApprovalLevel: () => "bypass-approval" },
  );
  assert.equal(
    service.shouldExecuteInBackground?.({ name: "web_fetch", url: "https://example.com/" }),
    true,
  );
  assert.equal(
    service.backgroundStatusText?.({ name: "web_fetch", url: "https://example.com/" }),
    undefined,
  );
});

test("web_fetch returns image part for supported remote image responses", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-web-fetch-image-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");
  const originalFetch = globalThis.fetch;

  try {
    await mkdir(spiritDataDir, { recursive: true });
    globalThis.fetch = createMockImageFetch();

    const service = new NodeHostToolService(
      { workspaceRoot, spiritDataDir },
      {
        getModelCompatibilityProfile: () => ({
          hasExplicitCapabilities: true,
          capabilities: { imageInput: true },
        }),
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
    globalThis.fetch = originalFetch;
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("web_fetch returns blocked-image text without image part for remote image responses", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-web-fetch-blocked-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");
  const originalFetch = globalThis.fetch;

  try {
    await mkdir(spiritDataDir, { recursive: true });
    globalThis.fetch = createMockImageFetch();

    const service = new NodeHostToolService(
      { workspaceRoot, spiritDataDir },
      {
        getModelCompatibilityProfile: () => ({
          hasExplicitCapabilities: true,
          capabilities: {},
        }),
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
    globalThis.fetch = originalFetch;
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

const MINIMAL_MP4_BYTES = Buffer.from([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32, 0x00, 0x00, 0x00, 0x00,
  0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
]);

test("saveGeneratedImage returns a managed markdown reference instead of a raw local path", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-generated-image-ref-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");

  try {
    await mkdir(spiritDataDir, { recursive: true });

    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    const saved = await service.saveGeneratedImage({
      data: Buffer.from(ONE_PIXEL_PNG_BASE64, "base64"),
      mediaType: "image/png",
      prompt: "concept image",
      model: "test-image-model",
    });

    assert.equal(dirname(saved.path), join(spiritDataDir, "generated-images"));
    assert.equal(
      saved.markdownRef,
      `${product.urlProtocol}://generated/image/${encodeURIComponent(basename(saved.path))}`,
    );
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("saveGeneratedVideo returns a managed markdown reference instead of a raw local path", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-generated-video-ref-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");

  try {
    await mkdir(spiritDataDir, { recursive: true });

    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    const saved = await service.saveGeneratedVideo({
      data: MINIMAL_MP4_BYTES,
      mediaType: "video/mp4",
      prompt: "concept video",
      model: "test-video-model",
    });

    assert.equal(dirname(saved.path), join(spiritDataDir, "generated-videos"));
    assert.equal(
      saved.markdownRef,
      `${product.urlProtocol}://generated/video/${encodeURIComponent(basename(saved.path))}`,
    );
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("read_file accepts Spirit-managed generated image refs without leaking local paths", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-managed-image-read-"));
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
      },
    );

    const saved = await service.saveGeneratedImage({
      data: Buffer.from(ONE_PIXEL_PNG_BASE64, "base64"),
      mediaType: "image/png",
      prompt: "concept image",
      model: "test-image-model",
    });

    const authorization = await service.authorize({
      name: "read_file",
      path: saved.markdownRef ?? "",
    });
    assert.deepEqual(authorization, { kind: "allowed" });

    const output = await service.execute({
      name: "read_file",
      path: saved.markdownRef ?? "",
    });
    assertHostToolExecutionOutput(output);
    const parsed = JSON.parse(output.summaryText) as {
      kind: string;
      path: string;
      attached: boolean;
    };
    assert.equal(parsed.kind, "image");
    assert.equal(parsed.path, saved.markdownRef);
    assert.equal(parsed.attached, true);
    assert.doesNotMatch(output.summaryText, new RegExp(escapeRegExp(saved.path)));
    assert.equal(
      output.content.some((part) => part.type === "image"),
      true,
    );
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("read_file accepts Spirit-managed generated image refs with mixed-case URL scheme and host", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-managed-image-read-case-"));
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
      },
    );

    const saved = await service.saveGeneratedImage({
      data: Buffer.from(ONE_PIXEL_PNG_BASE64, "base64"),
      mediaType: "image/png",
      prompt: "concept image",
      model: "test-image-model",
    });
    const mixedCaseRef = saved.markdownRef.replace(
      `${product.urlProtocol}://generated/image/`,
      `${product.urlProtocol.toUpperCase()}://GENERATED/image/`,
    );

    const authorization = await service.authorize({
      name: "read_file",
      path: mixedCaseRef,
    });
    assert.deepEqual(authorization, { kind: "allowed" });

    const output = await service.execute({
      name: "read_file",
      path: mixedCaseRef,
    });
    assertHostToolExecutionOutput(output);
    const parsed = JSON.parse(output.summaryText) as { kind: string; path: string };
    assert.equal(parsed.kind, "image");
    assert.equal(parsed.path, mixedCaseRef);
    assert.equal(
      output.content.some((part) => part.type === "image"),
      true,
    );
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("read_file missing Spirit-managed generated image ref reports sanitized error", async () => {
  const workspaceRoot = await mkdtemp(
    join(tmpdir(), "spirit-host-tools-missing-managed-image-read-"),
  );
  const spiritDataDir = join(workspaceRoot, ".spirit-data");
  const missingRef = `${product.urlProtocol}://generated/image/missing-image.png`;
  const leakedLocalPath = join(spiritDataDir, "generated-images", "missing-image.png");

  try {
    await mkdir(spiritDataDir, { recursive: true });

    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    await assert.rejects(
      () =>
        service.execute({
          name: "read_file",
          path: missingRef,
        }),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, new RegExp(escapeRegExp(missingRef)));
        assert.doesNotMatch(error.message, new RegExp(escapeRegExp(leakedLocalPath)));
        return true;
      },
    );
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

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

test("requestFromFunctionCall parses grep glob", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-search-glob-parse-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");

  try {
    await mkdir(spiritDataDir, { recursive: true });

    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    const request = await service.requestFromFunctionCall(
      "grep",
      '{"pattern":"needle","glob":"src/**/*.ts"}',
    );

    assert.deepEqual(request, {
      name: "grep",
      pattern: "needle",
      glob: "src/**/*.ts",
    });
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("requestFromFunctionCall preserves the subagent continuation session ID and model", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-subagent-session-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");
  const sessionId = "00000000-0000-4000-8000-000000000020";

  try {
    await mkdir(spiritDataDir, { recursive: true });
    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    const request = await service.requestFromFunctionCall(
      "subagent",
      JSON.stringify({
        prompt: "Continue the existing session",
        model: "alpha::vendor/shared",
        session_id: sessionId,
        background: { type: false },
      }),
    );

    assert.deepEqual(request, {
      name: "subagent",
      prompt: "Continue the existing session",
      model: "alpha::vendor/shared",
      sessionId,
      background: { type: false },
    });
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("grep matches ripgrep regular expressions by default", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-search-regexp-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");

  try {
    await mkdir(spiritDataDir, { recursive: true });
    await writeFile(join(workspaceRoot, "alpha.txt"), "runtime    parity\nsecond line\n");
    await writeFile(join(workspaceRoot, "beta.txt"), "no match here\n");

    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    const output = await service.execute({
      name: "grep",
      pattern: "runtime\\s+parity",
    });

    assertTextToolOutput(output);
    const parsed = JSON.parse(output) as {
      matches: Array<{ file: string; line: number; text: string }>;
    };
    assert.deepEqual(parsed.matches, [
      { file: "alpha.txt", line: 1, text: "runtime    parity", kind: "match" },
    ]);
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("grep is case-sensitive by default and -i ignores case", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-search-case-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");

  try {
    await mkdir(spiritDataDir, { recursive: true });
    await writeFile(join(workspaceRoot, "alpha.txt"), "Runtime    parity\n");

    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    const sensitive = await service.execute({
      name: "grep",
      pattern: "runtime",
    });
    assertTextToolOutput(sensitive);
    assert.deepEqual(JSON.parse(sensitive), {
      mode: "content",
      matches: [],
      totalMatches: 0,
      offset: 0,
      truncated: false,
    });

    const insensitive = await service.execute({
      name: "grep",
      pattern: "runtime",
      caseInsensitive: true,
    });
    assertTextToolOutput(insensitive);
    const parsedInsensitive = JSON.parse(insensitive) as {
      matches: Array<{ file: string; line: number; text: string; kind: string }>;
    };
    assert.deepEqual(parsedInsensitive.matches, [
      { file: "alpha.txt", line: 1, text: "Runtime    parity", kind: "match" },
    ]);
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("grep lists matching files in files_with_matches mode", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-search-files-mode-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");

  try {
    await mkdir(spiritDataDir, { recursive: true });
    await writeFile(join(workspaceRoot, "alpha.txt"), "needle one\nneedle two\n");
    await writeFile(join(workspaceRoot, "beta.txt"), "needle here\n");
    await writeFile(join(workspaceRoot, "gamma.txt"), "no hit\n");

    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    const output = await service.execute({
      name: "grep",
      pattern: "needle",
      outputMode: "files_with_matches",
    });

    assertTextToolOutput(output);
    const parsed = JSON.parse(output) as { mode: string; files: string[] };
    assert.equal(parsed.mode, "files_with_matches");
    assert.deepEqual([...parsed.files].sort(), ["alpha.txt", "beta.txt"]);
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("grep reports per-file counts in count_matches mode", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-search-count-mode-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");

  try {
    await mkdir(spiritDataDir, { recursive: true });
    await writeFile(join(workspaceRoot, "alpha.txt"), "needle one\nneedle two\n");
    await writeFile(join(workspaceRoot, "beta.txt"), "needle here\n");

    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    const output = await service.execute({
      name: "grep",
      pattern: "needle",
      outputMode: "count_matches",
    });

    assertTextToolOutput(output);
    const parsed = JSON.parse(output) as {
      mode: string;
      counts: Array<{ file: string; count: number }>;
    };
    assert.equal(parsed.mode, "count_matches");
    assert.deepEqual(
      [...parsed.counts].sort((a, b) => a.file.localeCompare(b.file)),
      [
        { file: "alpha.txt", count: 2 },
        { file: "beta.txt", count: 1 },
      ],
    );
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("grep pages content results with head_limit and offset", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-search-paging-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");

  try {
    await mkdir(spiritDataDir, { recursive: true });
    await writeFile(join(workspaceRoot, "alpha.txt"), "needle 1\nneedle 2\nneedle 3\nneedle 4\n");

    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    const firstPage = await service.execute({
      name: "grep",
      pattern: "needle",
      headLimit: 2,
    });
    assertTextToolOutput(firstPage);
    assert.deepEqual(JSON.parse(firstPage), {
      mode: "content",
      matches: [
        { file: "alpha.txt", line: 1, text: "needle 1", kind: "match" },
        { file: "alpha.txt", line: 2, text: "needle 2", kind: "match" },
      ],
      totalMatches: 4,
      offset: 0,
      truncated: true,
      nextOffset: 2,
    });

    const secondPage = await service.execute({
      name: "grep",
      pattern: "needle",
      headLimit: 2,
      offset: 2,
    });
    assertTextToolOutput(secondPage);
    assert.deepEqual(JSON.parse(secondPage), {
      mode: "content",
      matches: [
        { file: "alpha.txt", line: 3, text: "needle 3", kind: "match" },
        { file: "alpha.txt", line: 4, text: "needle 4", kind: "match" },
      ],
      totalMatches: 4,
      offset: 2,
      truncated: false,
    });
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("grep omits line numbers in content mode when -n is false", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-search-no-line-numbers-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");

  try {
    await mkdir(spiritDataDir, { recursive: true });
    await writeFile(join(workspaceRoot, "alpha.txt"), "needle here\n");

    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    const output = await service.execute({
      name: "grep",
      pattern: "needle",
      lineNumbers: false,
    });

    assertTextToolOutput(output);
    const parsed = JSON.parse(output) as {
      matches: Array<{ file: string; line?: number; text: string; kind: string }>;
    };
    assert.deepEqual(parsed.matches, [{ file: "alpha.txt", text: "needle here", kind: "match" }]);
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("grep shows context lines around matches with -C", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-search-context-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");

  try {
    await mkdir(spiritDataDir, { recursive: true });
    await writeFile(
      join(workspaceRoot, "alpha.txt"),
      "before\nneedle one\nafter\nfiller\nfiller\nfiller\nbefore two\nneedle two\nafter two\n",
    );

    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    const output = await service.execute({
      name: "grep",
      pattern: "needle",
      contextLines: 1,
    });

    assertTextToolOutput(output);
    const parsed = JSON.parse(output) as {
      matches: Array<{ file: string; line: number; text: string; kind: string }>;
    };
    assert.deepEqual(parsed.matches, [
      { file: "alpha.txt", line: 1, text: "before", kind: "context" },
      { file: "alpha.txt", line: 2, text: "needle one", kind: "match" },
      { file: "alpha.txt", line: 3, text: "after", kind: "context" },
      { file: "alpha.txt", line: 7, text: "before two", kind: "context" },
      { file: "alpha.txt", line: 8, text: "needle two", kind: "match" },
      { file: "alpha.txt", line: 9, text: "after two", kind: "context" },
    ]);
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("grep restricts search to a ripgrep file type", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-search-type-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");

  try {
    await mkdir(spiritDataDir, { recursive: true });
    await writeFile(join(workspaceRoot, "alpha.ts"), "needle\n");
    await writeFile(join(workspaceRoot, "beta.txt"), "needle\n");

    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    const output = await service.execute({
      name: "grep",
      pattern: "needle",
      fileType: "ts",
    });

    assertTextToolOutput(output);
    const parsed = JSON.parse(output) as {
      matches: Array<{ file: string; line: number; text: string; kind: string }>;
    };
    assert.deepEqual(parsed.matches, [
      { file: "alpha.ts", line: 1, text: "needle", kind: "match" },
    ]);
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("grep searches gitignored files with include_ignored", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-search-ignored-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");

  try {
    await mkdir(spiritDataDir, { recursive: true });
    await execFileAsync("git", ["init"], { cwd: workspaceRoot, windowsHide: true });
    await writeFile(join(workspaceRoot, ".gitignore"), "ignored.txt\n", "utf8");
    await writeFile(join(workspaceRoot, "ignored.txt"), "needle here\n", "utf8");

    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    const output = await service.execute({
      name: "grep",
      pattern: "needle",
      includeIgnored: true,
    });

    assertTextToolOutput(output);
    const parsed = JSON.parse(output) as {
      matches: Array<{ file: string; line: number; text: string; kind: string }>;
    };
    assert.deepEqual(parsed.matches, [
      { file: "ignored.txt", line: 1, text: "needle here", kind: "match" },
    ]);
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("grep matches across line boundaries with multiline", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-search-multiline-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");

  try {
    await mkdir(spiritDataDir, { recursive: true });
    await writeFile(join(workspaceRoot, "alpha.txt"), "foo\nbar\nplain\n");

    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    const output = await service.execute({
      name: "grep",
      pattern: "foo\\nbar",
      multiline: true,
    });

    assertTextToolOutput(output);
    const parsed = JSON.parse(output) as {
      matches: Array<{ file: string; line: number; text: string; kind: string }>;
    };
    assert.deepEqual(parsed.matches, [
      { file: "alpha.txt", line: 1, text: "foo\nbar", kind: "match" },
    ]);
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("requestFromFunctionCall parses grep output mode and paging fields", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-search-parse-modes-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");

  try {
    await mkdir(spiritDataDir, { recursive: true });

    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    const request = await service.requestFromFunctionCall(
      "grep",
      '{"pattern":"needle","output_mode":"files_with_matches","head_limit":50,"offset":10,"-n":false}',
    );

    assert.deepEqual(request, {
      name: "grep",
      pattern: "needle",
      outputMode: "files_with_matches",
      headLimit: 50,
      offset: 10,
      lineNumbers: false,
    });
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("requestFromFunctionCall parses grep context options", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-search-parse-context-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");

  try {
    await mkdir(spiritDataDir, { recursive: true });

    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    const request = await service.requestFromFunctionCall(
      "grep",
      '{"pattern":"needle","-A":2,"-B":1,"-C":3}',
    );

    assert.deepEqual(request, {
      name: "grep",
      pattern: "needle",
      afterContext: 2,
      beforeContext: 1,
      contextLines: 3,
    });
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("requestFromFunctionCall parses grep type, include_ignored, and multiline", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-search-parse-filters-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");

  try {
    await mkdir(spiritDataDir, { recursive: true });

    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    const request = await service.requestFromFunctionCall(
      "grep",
      '{"pattern":"needle","type":"ts","include_ignored":true,"multiline":true}',
    );

    assert.deepEqual(request, {
      name: "grep",
      pattern: "needle",
      fileType: "ts",
      includeIgnored: true,
      multiline: true,
    });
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

test("grep rejects invalid regular expressions with a clear error", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-search-regexp-error-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");

  try {
    await mkdir(spiritDataDir, { recursive: true });

    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    await assert.rejects(
      () =>
        service.execute({
          name: "grep",
          pattern: "(",
        }),
      /Invalid regex/u,
    );
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("grep skips files matched by .gitignore", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-search-gitignore-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");

  try {
    await mkdir(spiritDataDir, { recursive: true });
    await execFileAsync("git", ["init"], { cwd: workspaceRoot, windowsHide: true });
    await writeFile(join(workspaceRoot, ".gitignore"), "ignored.txt\n", "utf8");
    await writeFile(join(workspaceRoot, "ignored.txt"), "needle here\n", "utf8");
    await writeFile(join(workspaceRoot, "tracked.txt"), "needle here\n", "utf8");

    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    const output = await service.execute({
      name: "grep",
      pattern: "needle",
    });

    assertTextToolOutput(output);
    const parsed = JSON.parse(output) as {
      matches: Array<{ file: string; line: number; text: string; kind: string }>;
    };
    assert.deepEqual(parsed.matches, [
      { file: "tracked.txt", line: 1, text: "needle here", kind: "match" },
    ]);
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

test("requestFromFunctionCall parses glob pattern", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-glob-parse-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");

  try {
    await mkdir(spiritDataDir, { recursive: true });

    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    const request = await service.requestFromFunctionCall("glob", '{"pattern":"src/**/*.ts"}');

    assert.deepEqual(request, {
      name: "glob",
      pattern: "src/**/*.ts",
    });
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("requestFromFunctionCall parses grep -i flag", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-search-parse-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");

  try {
    await mkdir(spiritDataDir, { recursive: true });

    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    const request = await service.requestFromFunctionCall(
      "grep",
      '{"pattern":"runtime\\\\s+parity","-i":true}',
    );

    assert.deepEqual(request, {
      name: "grep",
      pattern: "runtime\\s+parity",
      caseInsensitive: true,
    });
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

test("authorize asks for shell commands that match no rule (fail-safe)", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-auth-default-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");

  try {
    await mkdir(spiritDataDir, { recursive: true });

    const service = new NodeHostToolService(
      { workspaceRoot, spiritDataDir },
      { getApprovalLevel: () => "default" },
    );
    const decision = await service.authorize({
      name: "shell",
      command: "echo hello",
      reason: "test",
    });

    assert.equal(decision.kind, "need-approval");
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

test("authorize allows shell commands matched by an allow rule", async () => {
  const { workspaceRoot, spiritDataDir } = await createPermissionTestDirs();

  try {
    await writePermissionConfig(spiritDataDir, { shell: { "echo *": "allow" } });

    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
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

test("authorize asks for shell commands matched by an ask rule and offers remembering", async () => {
  const { workspaceRoot, spiritDataDir } = await createPermissionTestDirs();

  try {
    await writePermissionConfig(spiritDataDir, { shell: { "npm *": "ask" } });

    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    const decision = await service.authorize({
      name: "shell",
      command: "npm test",
      reason: "test",
    });

    assert.ok(decision.kind === "need-approval");
    assert.equal(decision.approval.kind, "shell");
    if (decision.approval.kind === "shell") {
      assert.equal(decision.approval.command, "npm test");
      assert.equal(decision.approval.reason, "test");
      assert.ok(decision.approval.terminal.length > 0);
    }
    assert.deepEqual(decision.rememberTarget, { kind: "shell", command: "npm test" });
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("authorize denies shell commands matched by a deny rule and names the rule", async () => {
  const { workspaceRoot, spiritDataDir } = await createPermissionTestDirs();

  try {
    await writePermissionConfig(spiritDataDir, { shell: { "rm -rf *": "deny" } });

    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    const decision = await service.authorize({
      name: "shell",
      command: "rm -rf build-output",
      reason: "test",
    });

    assert.deepEqual(decision, {
      kind: "denied",
      reason:
        'command segment "rm -rf build-output" matched deny rule "rm -rf *" in permission.shell',
    });
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("authorize denies a composite shell command when a later segment matches a deny rule", async () => {
  const { workspaceRoot, spiritDataDir } = await createPermissionTestDirs();

  try {
    await writePermissionConfig(spiritDataDir, { shell: { allowed: "allow", "evil *": "deny" } });

    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    const decision = await service.authorize({
      name: "shell",
      command: "allowed && evil",
      reason: "test",
    });

    assert.deepEqual(decision, {
      kind: "denied",
      reason: 'command segment "evil" matched deny rule "evil *" in permission.shell',
    });
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("authorize shell deny wins over an allow-everything rule regardless of rule order", async () => {
  const { workspaceRoot, spiritDataDir } = await createPermissionTestDirs();

  try {
    await writePermissionConfig(spiritDataDir, { shell: { "evil *": "deny", "*": "allow" } });

    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    const denied = await service.authorize({
      name: "shell",
      command: "evil thing",
      reason: "test",
    });
    assert.equal(denied.kind, "denied");

    const allowed = await service.authorize({
      name: "shell",
      command: "echo hello",
      reason: "test",
    });
    assert.deepEqual(allowed, { kind: "allowed" });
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

test("authorize folds a read_file ask rule to allow under bypass-approval and asks otherwise", async () => {
  const { workspaceRoot, spiritDataDir } = await createPermissionTestDirs();
  const externalRoot = await createCanonicalTempDir("spirit-host-tools-external-");

  try {
    const externalPath = join(externalRoot, "note.txt");
    await writeFile(externalPath, "hello\n");
    const canonical = await realpath(externalPath);
    await writePermissionConfig(spiritDataDir, { read_file: { [join(externalRoot, "*")]: "ask" } });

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

test("authorize denies a workspace-internal read matched by a deny rule", async () => {
  const { workspaceRoot, spiritDataDir } = await createPermissionTestDirs();

  try {
    await mkdir(join(workspaceRoot, "config"), { recursive: true });
    const envPath = join(workspaceRoot, "config", ".env");
    await writeFile(envPath, "SECRET=1\n");
    await writePermissionConfig(spiritDataDir, { read_file: { "*/.env*": "deny" } });

    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    const decision = await service.authorize({ name: "read_file", path: envPath });

    assert.deepEqual(decision, {
      kind: "denied",
      reason: `path "${await realpath(envPath)}" matched deny rule "*/.env*" in permission.read_file`,
    });
  } finally {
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

test("authorize read_file expands ~ in patterns at config load", async () => {
  const { workspaceRoot, spiritDataDir } = await createPermissionTestDirs();
  const fakeHome = await createCanonicalTempDir("spirit-host-tools-home-");
  const previousHome = process.env["HOME"];
  const previousUserProfile = process.env["USERPROFILE"];

  try {
    process.env["HOME"] = fakeHome;
    process.env["USERPROFILE"] = fakeHome;
    await mkdir(join(fakeHome, "private"), { recursive: true });
    const secretPath = join(fakeHome, "private", "secret.txt");
    await writeFile(secretPath, "top secret\n");
    await writePermissionConfig(spiritDataDir, { read_file: { "~/private/*": "deny" } });

    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    const decision = await service.authorize({ name: "read_file", path: secretPath });

    assert.ok(decision.kind === "denied");
    assert.match(decision.reason, /matched deny rule /u);
    assert.match(decision.reason, /private\/\*" in permission\.read_file$/u);
  } finally {
    if (previousHome === undefined) {
      delete process.env["HOME"];
    } else {
      process.env["HOME"] = previousHome;
    }
    if (previousUserProfile === undefined) {
      delete process.env["USERPROFILE"];
    } else {
      process.env["USERPROFILE"] = previousUserProfile;
    }
    await rm(fakeHome, { recursive: true, force: true });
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

test("requestFromFunctionCall accepts empty arguments for finish_task", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-finish-task-parse-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");

  try {
    await mkdir(spiritDataDir, { recursive: true });

    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    const request = await service.requestFromFunctionCall("finish_task", "   ");

    assert.deepEqual(request, {
      name: "finish_task",
    });
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("create_plan writes plans/{name}.md and rejects duplicate names", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-create-plan-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");

  try {
    await mkdir(spiritDataDir, { recursive: true });

    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    const request = await service.requestFromFunctionCall(
      "create_plan",
      JSON.stringify({ name: "demo-plan", content: "# Demo\n\n- [ ] ship it" }),
    );

    assert.deepEqual(request, {
      name: "create_plan",
      plan_name: "demo-plan",
      content: "# Demo\n\n- [ ] ship it",
    });

    const output = await service.execute(request);
    const parsedPlan = JSON.parse(String(output)) as {
      action: string;
      path: string;
      chars: number;
    };
    assert.equal(parsedPlan.action, "create_plan");
    assert.match(parsedPlan.path, /plans[\\/]+demo-plan\.md/);
    assert.equal(parsedPlan.chars, "# Demo\n\n- [ ] ship it".length);

    await assert.rejects(
      () =>
        service.execute({
          name: "create_plan",
          plan_name: "demo-plan",
          content: "# Again",
        }),
      /Plan file already exists/u,
    );
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("create_automation writes automation file when defaults are provided", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-create-automation-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");
  let createdId: string | undefined;

  try {
    await mkdir(spiritDataDir, { recursive: true });

    const service = new NodeHostToolService(
      { workspaceRoot, spiritDataDir },
      {
        getAutomationCreateDefaults: () => ({
          workspaceRoot,
          modelRef: { providerId: "openai", name: "test-model" },
        }),
        onAutomationCreated: (definition) => {
          createdId = definition.id;
        },
      },
    );
    const request = await service.requestFromFunctionCall(
      "create_automation",
      JSON.stringify({
        overview: "Check CI status and summarize failures.",
        trigger: {
          kind: "time",
          schedule: { kind: "weekly", weekday: 1, hour: 9, minute: 0 },
        },
      }),
    );

    assert.equal(request.name, "create_automation");
    assert.equal(request.title, "Check CI status and summarize failures.");
    assert.deepEqual(request.trigger, {
      kind: "time",
      schedule: { kind: "weekly", weekday: 1, hour: 9, minute: 0 },
    });
    assert.equal(request.approval_level, "default");

    const output = await service.execute(request);
    const parsedAutomation = JSON.parse(String(output)) as { action: string; id: string };
    assert.equal(parsedAutomation.action, "create_automation");
    assert.equal(parsedAutomation.id, createdId);
    assert.ok(createdId);
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("create_file is rejected for new files under plans/", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-plans-whitelist-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");

  try {
    await mkdir(join(spiritDataDir, "plans"), { recursive: true });

    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    await assert.rejects(
      () =>
        service.execute({
          name: "create_file",
          path: join(spiritDataDir, "plans", "blocked.md"),
          content: "nope",
        }),
      /create_plan/,
    );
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

test("grep finds matches in dot-directories when targeted via glob", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-host-tools-grep-dotdir-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");

  try {
    await mkdir(join(workspaceRoot, ".spec"), { recursive: true });
    await mkdir(spiritDataDir, { recursive: true });
    await writeFile(join(workspaceRoot, ".spec", "config.md"), "# Config\n## Rules\n", "utf8");

    const service = new NodeHostToolService({ workspaceRoot, spiritDataDir });
    const output = await service.execute({
      name: "grep",
      pattern: "^#{1,3} ",
      glob: ".spec/config.md",
    });

    assertTextToolOutput(output);
    const parsed = JSON.parse(output) as {
      matches: Array<{ file: string; line: number; text: string; kind: string }>;
    };
    assert.deepEqual(parsed.matches, [
      { file: ".spec/config.md", line: 1, text: "# Config", kind: "match" },
      { file: ".spec/config.md", line: 2, text: "## Rules", kind: "match" },
    ]);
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

function escapeRegExp(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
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
    assert.equal(await service.resolveReadFilePath(download), await realpath(download));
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
    await mkdir(join(spiritDataDir, "plans"), { recursive: true });
    const planPath = join(spiritDataDir, "plans", "roadmap.md");
    await writeFile(planPath, "# Plan\n", "utf8");

    const cfgPath = configFilePath(spiritDataDir);
    const trustPath = join(spiritDataDir, "workspace-capability-trust.json");
    const hooksPath = join(spiritDataDir, "hooks.json");
    const tasksPath = join(spiritDataDir, "tasks.json");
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

    // Other spiritDataDir files (hooks.json, tasks.json, etc.) are denied under bypass-approval
    // while still prompting for explicit user approval under default mode.
    assert.equal(
      (await bypassService.authorize({ name: "create_file", path: hooksPath, content: "{}" })).kind,
      "denied",
    );
    assert.equal(
      (await bypassService.authorize({ name: "create_file", path: tasksPath, content: "{}" })).kind,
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

    // Revising plans/ and writing normal workspace files remain allowed under bypass-approval.
    assert.deepEqual(
      await bypassService.authorize({
        name: "edit_file",
        path: planPath,
        old_text: "# Plan",
        new_text: "# Updated Plan",
      }),
      { kind: "allowed" },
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
