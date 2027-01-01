import { test } from "vitest";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { promisify } from "node:util";

import { CONTEXT_INJECTION_MAX_BYTES } from "@spiritagent/agent-core";

import {
  classifyLocalFileComposerRoute,
  clearWorkspaceFileReferenceIndexCache,
  collectWorkspaceFileReferenceIndex,
  getWorkspaceFileReferenceIndexSnapshot,
  localFileAttachmentFromPath,
  listCachedWorkspaceFileReferenceSuggestions,
  workspaceFileReferenceAttachmentFromPath,
} from "./workspace-file-references.js";
import {
  computeWorkspaceFileReferenceSuggestions,
  currentWorkspaceFileReferenceQuery,
} from "./workspace-file-reference-query.js";

test("current query tracks token under cursor", () => {
  assert.deepEqual(
    currentWorkspaceFileReferenceQuery("@host_runtime.rs", Array.from("@host_runtime.rs").length),
    {
      start: 0,
      end: Array.from("@host_runtime.rs").length,
      raw: "@host_runtime.rs",
    },
  );

  assert.deepEqual(
    currentWorkspaceFileReferenceQuery(
      "先看 @host_runtime.rs 再说",
      Array.from("先看 @host").length,
    ),
    {
      start: Array.from("先看 ").length,
      end: Array.from("先看 @host_runtime.rs").length,
      raw: "@host_runtime.rs",
    },
  );

  assert.equal(
    currentWorkspaceFileReferenceQuery("@host_runtime.rs ", Array.from("@host_runtime.rs ").length),
    undefined,
  );
});

test("fuzzy suggestions prioritize exact basename match", () => {
  const files = ["src/host_runtime.rs", "src/runtime/host_runtime.rs", "src/runtime_handle.rs"];

  assert.deepEqual(computeWorkspaceFileReferenceSuggestions("@host_runtime.rs", files), [
    "src/host_runtime.rs",
    "src/runtime/host_runtime.rs",
  ]);
});

test("fuzzy suggestions include directories and prioritize exact directory basename match", () => {
  const files = [
    "apps/desktop/src/lib/desktop-shell.ts",
    "apps/desktop/electron/main.ts",
    "packages/other/desktop-helper.ts",
  ];

  const suggestions = computeWorkspaceFileReferenceSuggestions("@Desktop", files);
  assert.equal(suggestions[0], "apps/desktop/");
  assert.ok(suggestions.includes("apps/desktop/electron/main.ts"));
  assert.ok(suggestions.includes("packages/other/desktop-helper.ts"));
});

test("collect workspace file index respects root gitignore and default ignored dirs", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-domain-file-ref-"));
  try {
    await mkdir(join(workspaceRoot, "src"), { recursive: true });
    await mkdir(join(workspaceRoot, "node_modules", "pkg"), { recursive: true });
    await mkdir(join(workspaceRoot, "ignored-dir"), { recursive: true });
    await writeFile(join(workspaceRoot, ".gitignore"), "ignored-dir/\n");
    await writeFile(join(workspaceRoot, "README.md"), "# hello\n");
    await writeFile(join(workspaceRoot, "src", "main.ts"), "console.log(1);\n");
    await writeFile(
      join(workspaceRoot, "node_modules", "pkg", "index.js"),
      "module.exports = {};\n",
    );
    await writeFile(join(workspaceRoot, "ignored-dir", "secret.txt"), "hidden\n");

    await clearWorkspaceFileReferenceIndexCache(workspaceRoot);
    const files = await collectWorkspaceFileReferenceIndex(workspaceRoot);
    assert.deepEqual(files, [".gitignore", "README.md", "src/main.ts"]);
  } finally {
    await clearWorkspaceFileReferenceIndexCache(workspaceRoot);
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("Git file references exclude only complete ignored segments, including the final name", async () => {
  const root = await mkdtemp(join(tmpdir(), "spirit-git-file-ref-"));
  try {
    await promisify(execFile)("git", ["init", "-q"], { cwd: root, windowsHide: true });
    await mkdir(join(root, "src", "obj"), { recursive: true });
    await mkdir(join(root, "xgit"));
    const kept = ["src/bin.ts", "xgit/targeted.ts"];
    for (const path of [...kept, "src/target", "src/obj/hidden.ts", "bin"]) {
      await writeFile(join(root, path), "");
    }
    if (sep === "/") {
      await writeFile(join(root, "src\\bin.ts"), "");
      await writeFile(join(root, "src\\obj\\hidden.ts"), "");
      await writeFile(join(root, "bin\n"), "");
      kept.push("src/bin.ts", "bin\n");
    }
    await promisify(execFile)("git", ["add", "-f", "."], { cwd: root, windowsHide: true });
    assert.deepEqual(
      await collectWorkspaceFileReferenceIndex(root),
      kept.sort(new Intl.Collator().compare),
    );
  } finally {
    await clearWorkspaceFileReferenceIndexCache(root);
    await rm(root, { recursive: true, force: true });
  }
});

test("collect workspace file index respects nested gitignore without git", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-domain-file-ref-nested-"));
  try {
    await mkdir(join(workspaceRoot, "src", "pkg"), { recursive: true });
    await writeFile(join(workspaceRoot, "src", ".gitignore"), "pkg/\n");
    await writeFile(join(workspaceRoot, "src", "main.ts"), "console.log(1);\n");
    await writeFile(join(workspaceRoot, "src", "pkg", "ignored.ts"), "export {};\n");

    await clearWorkspaceFileReferenceIndexCache(workspaceRoot);
    const files = await collectWorkspaceFileReferenceIndex(workspaceRoot);
    assert.deepEqual(files, ["src/.gitignore", "src/main.ts"]);
  } finally {
    await clearWorkspaceFileReferenceIndexCache(workspaceRoot);
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("cached workspace file suggestions do not block on cold index", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-domain-file-ref-cached-"));
  try {
    await writeFile(join(workspaceRoot, "README.md"), "# hello\n");

    await clearWorkspaceFileReferenceIndexCache(workspaceRoot);
    const cold = await listCachedWorkspaceFileReferenceSuggestions(
      workspaceRoot,
      "@README",
      Array.from("@README").length,
    );
    assert.deepEqual(cold?.suggestions, []);
    assert.equal(cold?.indexReady, false);

    await collectWorkspaceFileReferenceIndex(workspaceRoot);
    const warm = await listCachedWorkspaceFileReferenceSuggestions(
      workspaceRoot,
      "@README",
      Array.from("@README").length,
    );
    assert.deepEqual(warm?.suggestions, ["README.md"]);
    assert.equal(warm?.indexReady, true);
  } finally {
    await clearWorkspaceFileReferenceIndexCache(workspaceRoot);
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("collectWorkspaceFileReferenceIndex reuses a frozen cached array reference while snapshots stay mutable copies", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-domain-file-ref-freeze-"));
  try {
    await mkdir(join(workspaceRoot, "src"), { recursive: true });
    await writeFile(join(workspaceRoot, "README.md"), "# hello\n");
    await writeFile(join(workspaceRoot, "src", "main.ts"), "export {};\n");

    await clearWorkspaceFileReferenceIndexCache(workspaceRoot);
    const first = await collectWorkspaceFileReferenceIndex(workspaceRoot);
    const second = await collectWorkspaceFileReferenceIndex(workspaceRoot);

    assert.equal(first, second);
    assert.equal(Object.isFrozen(first), true);
    assert.throws(() => {
      (first as string[]).push("mutated.ts");
    }, TypeError);

    const snapshot = await getWorkspaceFileReferenceIndexSnapshot(workspaceRoot);
    assert.equal(snapshot.ready, true);
    assert.notEqual(snapshot.files, first);
    assert.equal(Object.isFrozen(snapshot.files), false);
    snapshot.files.push("local-copy-only.ts");
    assert.deepEqual(await collectWorkspaceFileReferenceIndex(workspaceRoot), [
      "README.md",
      "src/main.ts",
    ]);
  } finally {
    await clearWorkspaceFileReferenceIndexCache(workspaceRoot);
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

const MINIMAL_MP4_HEADER = Buffer.from([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d,
]);

test("workspaceFileReferenceAttachmentFromPath truncates oversized workspace text and rejects missing or escaping paths", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-domain-file-attachment-"));
  try {
    const oversizedText = "a".repeat(CONTEXT_INJECTION_MAX_BYTES + 32);
    await writeFile(join(workspaceRoot, "README.md"), oversizedText);

    const attachment = await workspaceFileReferenceAttachmentFromPath(workspaceRoot, "README.md");
    assert.equal(attachment.kind, "text");
    assert.equal(attachment.path, "README.md");
    if (attachment.kind !== "text") {
      throw new Error("README.md should return a text attachment.");
    }
    assert.equal(attachment.totalBytes, oversizedText.length);
    assert.equal(attachment.truncated, true);
    assert.equal(
      attachment.content,
      `${"a".repeat(CONTEXT_INJECTION_MAX_BYTES)}\n\n...<file content truncated>`,
    );

    await assert.rejects(workspaceFileReferenceAttachmentFromPath(workspaceRoot, "missing.txt"), {
      code: "ENOENT",
    });
    await assert.rejects(
      workspaceFileReferenceAttachmentFromPath(workspaceRoot, "../outside.txt"),
      /outside the workspace/u,
    );
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("workspaceFileReferenceAttachmentFromPath resolves absolute external text paths", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-domain-ws-"));
  const externalRoot = await mkdtemp(join(tmpdir(), "spirit-domain-ext-"));
  try {
    await writeFile(join(workspaceRoot, "README.md"), "# workspace\n");
    const externalFile = join(externalRoot, "notes.txt");
    await writeFile(externalFile, "external note content\n");
    const externalRef = externalFile.replace(/\\/gu, "/");

    const attachment = await workspaceFileReferenceAttachmentFromPath(workspaceRoot, externalRef);
    assert.equal(attachment.kind, "text");
    assert.equal(attachment.path, externalRef);
    if (attachment.kind !== "text") {
      throw new Error("notes.txt should return a text attachment.");
    }
    assert.equal(attachment.truncated, false);
    assert.equal(attachment.content, "external note content\n");
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
    await rm(externalRoot, { recursive: true, force: true });
  }
});

test("workspaceFileReferenceAttachmentFromPath resolves absolute external image and video paths", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-domain-ws-abs-media-"));
  const externalRoot = await mkdtemp(join(tmpdir(), "spirit-domain-ext-media-"));
  try {
    await writeFile(join(workspaceRoot, "README.md"), "# workspace\n");
    const pngPath = join(externalRoot, "diagram.png");
    const mp4Path = join(externalRoot, "clip.mp4");
    await writeFile(
      pngPath,
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Zp1cAAAAASUVORK5CYII=",
        "base64",
      ),
    );
    await writeFile(mp4Path, MINIMAL_MP4_HEADER);
    const pngRef = pngPath.replace(/\\/gu, "/");
    const mp4Ref = mp4Path.replace(/\\/gu, "/");

    const pngAttachment = await workspaceFileReferenceAttachmentFromPath(workspaceRoot, pngRef);
    const mp4Attachment = await workspaceFileReferenceAttachmentFromPath(workspaceRoot, mp4Ref);
    assert.equal(pngAttachment.kind, "image");
    assert.equal(pngAttachment.path, pngRef);
    assert.equal(mp4Attachment.kind, "video");
    assert.equal(mp4Attachment.path, mp4Ref);
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
    await rm(externalRoot, { recursive: true, force: true });
  }
});

test("absolute attachment paths preserve POSIX backslashes and use portable Windows separators", async ({
  onTestFinished,
}) => {
  const root = await mkdtemp(join(tmpdir(), "spirit-attachment-path-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "media\\clip.mp4");
  await mkdir(join(root, "media"));
  await writeFile(file, MINIMAL_MP4_HEADER);
  const reference = file.replaceAll(sep, "/");
  const local = await localFileAttachmentFromPath(file);
  assert.equal(local.path, reference);
  const attached = await workspaceFileReferenceAttachmentFromPath(root, reference);
  assert.equal(attached.kind, "video");
  assert.equal(attached.path, reference);
  await assert.rejects(
    workspaceFileReferenceAttachmentFromPath(root, "media\\..\\clip.mp4"),
    /outside the workspace/u,
  );
});

test("classifyLocalFileComposerRoute routes validated media and reference files", async () => {
  const externalRoot = await mkdtemp(join(tmpdir(), "spirit-domain-classify-"));
  try {
    const textPath = join(externalRoot, "notes.txt");
    const pngPath = join(externalRoot, "diagram.png");
    const mp4Path = join(externalRoot, "clip.mp4");
    const fakePngPath = join(externalRoot, "fake.png");
    const audioPath = join(externalRoot, "voice.mp3");
    const documentPath = join(externalRoot, "paper.pdf");
    await writeFile(textPath, "hello\n");
    await writeFile(
      pngPath,
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Zp1cAAAAASUVORK5CYII=",
        "base64",
      ),
    );
    await writeFile(mp4Path, MINIMAL_MP4_HEADER);
    await writeFile(fakePngPath, "not a png");
    await writeFile(audioPath, "ID3\u0004");
    await writeFile(documentPath, "%PDF-1.7\n");

    assert.equal(await classifyLocalFileComposerRoute(textPath), "reference");
    assert.equal(await classifyLocalFileComposerRoute(pngPath), "media");
    assert.equal(await classifyLocalFileComposerRoute(mp4Path), "media");
    assert.equal(await classifyLocalFileComposerRoute(audioPath), "media");
    assert.equal(await classifyLocalFileComposerRoute(documentPath), "media");
    assert.equal(await classifyLocalFileComposerRoute(fakePngPath), "reference");
    assert.equal((await localFileAttachmentFromPath(audioPath)).kind, "audio");
    assert.equal((await localFileAttachmentFromPath(documentPath)).kind, "document");
  } finally {
    await rm(externalRoot, { recursive: true, force: true });
  }
});
