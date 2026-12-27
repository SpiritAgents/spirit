import assert from "node:assert/strict";
import { test } from "vitest";

import {
  inferMarkdownWorkspaceLinkKind,
  resolveMarkdownWorkspaceLink,
  tryHandleMarkdownWorkspaceLink,
} from "../../src/lib/markdown-workspace-link.ts";

const workspaceRoot = "/Users/demo/spirit";
const docsDir = "/Users/demo/spirit/docs";

test("resolveMarkdownWorkspaceLink maps bare and parent-relative paths under workspace", () => {
  assert.deepEqual(
    resolveMarkdownWorkspaceLink("docs/README_zh-Hans-CN.md", {
      baseDir: workspaceRoot,
      workspaceRoot,
    }),
    {
      absolutePath: "/Users/demo/spirit/docs/README_zh-Hans-CN.md",
      relativePath: "docs/README_zh-Hans-CN.md",
      trailingSlash: false,
    },
  );
  assert.deepEqual(
    resolveMarkdownWorkspaceLink("packages/agent-core", { baseDir: workspaceRoot, workspaceRoot }),
    {
      absolutePath: "/Users/demo/spirit/packages/agent-core",
      relativePath: "packages/agent-core",
      trailingSlash: false,
    },
  );
  assert.deepEqual(
    resolveMarkdownWorkspaceLink("../packages/agent-core", { baseDir: docsDir, workspaceRoot }),
    {
      absolutePath: "/Users/demo/spirit/packages/agent-core",
      relativePath: "packages/agent-core",
      trailingSlash: false,
    },
  );
});

test("resolveMarkdownWorkspaceLink ignores http fragments and javascript", () => {
  assert.equal(
    resolveMarkdownWorkspaceLink("https://example.com/a.md", {
      baseDir: workspaceRoot,
      workspaceRoot,
    }),
    null,
  );
  assert.equal(
    resolveMarkdownWorkspaceLink("#desktop", { baseDir: workspaceRoot, workspaceRoot }),
    null,
  );
  assert.equal(
    resolveMarkdownWorkspaceLink("javascript:alert(1)", { baseDir: workspaceRoot, workspaceRoot }),
    null,
  );
});

test("resolveMarkdownWorkspaceLink rejects paths that escape the workspace", () => {
  assert.equal(
    resolveMarkdownWorkspaceLink("../../etc/passwd", { baseDir: docsDir, workspaceRoot }),
    null,
  );
  assert.equal(
    resolveMarkdownWorkspaceLink("/etc/passwd", { baseDir: docsDir, workspaceRoot }),
    null,
  );
  assert.equal(
    resolveMarkdownWorkspaceLink("/Users/demo/outside/secret.md", {
      baseDir: workspaceRoot,
      workspaceRoot,
    }),
    null,
  );
});

test("inferMarkdownWorkspaceLinkKind prefers stat then slash then extension", () => {
  assert.equal(
    inferMarkdownWorkspaceLinkKind(
      { relativePath: "LICENSE", trailingSlash: false },
      { exists: true, isFile: true },
    ),
    "file",
  );
  assert.equal(
    inferMarkdownWorkspaceLinkKind(
      { relativePath: "packages/agent-core", trailingSlash: false },
      { exists: true, isFile: false },
    ),
    "directory",
  );
  assert.equal(
    inferMarkdownWorkspaceLinkKind({
      relativePath: "docs/README_zh-Hans-CN.md",
      trailingSlash: false,
    }),
    "file",
  );
  assert.equal(
    inferMarkdownWorkspaceLinkKind({ relativePath: "packages/agent-core", trailingSlash: false }),
    "directory",
  );
  assert.equal(
    inferMarkdownWorkspaceLinkKind({ relativePath: "", trailingSlash: false }),
    "directory",
  );
});

test("tryHandleMarkdownWorkspaceLink opens files in a new tab and reveals directories", async () => {
  const opened = [];
  const revealed = [];
  const openedReady = Promise.withResolvers();
  const revealedReady = Promise.withResolvers();
  assert.equal(
    tryHandleMarkdownWorkspaceLink(
      "docs/README_zh-Hans-CN.md",
      {
        openWorkspaceFileInNewTab: (relativePath, options) => {
          opened.push({ relativePath, options });
          openedReady.resolve();
        },
        revealWorkspaceDirectory: (relativePath) => revealed.push(relativePath),
        statHostTextFile: async () => ({ exists: true, isFile: true }),
      },
      { baseDir: workspaceRoot, workspaceRoot },
    ),
    true,
  );
  assert.equal(
    tryHandleMarkdownWorkspaceLink(
      "packages/agent-core",
      {
        openWorkspaceFileInNewTab: (relativePath, options) =>
          opened.push({ relativePath, options }),
        revealWorkspaceDirectory: (relativePath) => {
          revealed.push(relativePath);
          revealedReady.resolve();
        },
        statHostTextFile: async () => ({ exists: true, isFile: false }),
      },
      { baseDir: workspaceRoot, workspaceRoot },
    ),
    true,
  );
  await Promise.all([openedReady.promise, revealedReady.promise]);
  assert.deepEqual(opened, [
    { relativePath: "docs/README_zh-Hans-CN.md", options: { viewMode: "preview" } },
  ]);
  assert.deepEqual(revealed, ["packages/agent-core"]);
});

test("tryHandleMarkdownWorkspaceLink falls back when stat rejects", async () => {
  const opened = [];
  const revealed = [];
  const openedReady = Promise.withResolvers();
  const revealedReady = Promise.withResolvers();
  assert.equal(
    tryHandleMarkdownWorkspaceLink(
      "docs/README_zh-Hans-CN.md",
      {
        openWorkspaceFileInNewTab: (relativePath, options) => {
          opened.push({ relativePath, options });
          openedReady.resolve();
        },
        revealWorkspaceDirectory: () => {},
        statHostTextFile: async () => {
          throw new Error("host unavailable");
        },
      },
      { baseDir: workspaceRoot, workspaceRoot },
    ),
    true,
  );
  assert.equal(
    tryHandleMarkdownWorkspaceLink(
      "packages/agent-core",
      {
        openWorkspaceFileInNewTab: () => {},
        revealWorkspaceDirectory: (relativePath) => {
          revealed.push(relativePath);
          revealedReady.resolve();
        },
        statHostTextFile: async () => {
          throw new Error("host unavailable");
        },
      },
      { baseDir: workspaceRoot, workspaceRoot },
    ),
    true,
  );
  await Promise.all([openedReady.promise, revealedReady.promise]);
  assert.deepEqual(opened, [
    { relativePath: "docs/README_zh-Hans-CN.md", options: { viewMode: "preview" } },
  ]);
  assert.deepEqual(revealed, ["packages/agent-core"]);
});

test("file URIs and relative anchors select inclusive source lines without changing normal previews", () => {
  const options = { baseDir: docsDir, workspaceRoot };
  const opened = [];
  const handlers = {
    openWorkspaceFileInNewTab: (...args) => opened.push(args),
    revealWorkspaceDirectory: assert.fail,
  };
  for (const href of [
    "file://localhost" + docsDir + "/a%20b%23c.md#L3-L7",
    "guide.md#L2",
    "../src/a.ts#L2-9",
    "guide.md#L8-L3",
    "guide.md#heading",
  ])
    assert.equal(tryHandleMarkdownWorkspaceLink(href, handlers, options), true);
  assert.deepEqual(opened, [
    ["docs/a b#c.md", { viewMode: "edit", reveal: { line: 3, endLine: 7 } }],
    ["docs/guide.md", { viewMode: "edit", reveal: { line: 2, endLine: 2 } }],
    ["src/a.ts", { viewMode: "edit", reveal: { line: 2, endLine: 9 } }],
    ["docs/guide.md", { viewMode: "preview" }],
    ["docs/guide.md", { viewMode: "preview" }],
  ]);
  assert.equal(
    resolveMarkdownWorkspaceLink("file:///C:/repo/a.ts#L1", {
      baseDir: "C:/repo",
      workspaceRoot: "C:/repo",
    }).relativePath,
    "a.ts",
  );
});

test("absolute links normalize dot segments and repeated separators before workspace mapping", () => {
  for (const path of ["/repo/./a.ts", "/repo//a.ts", "/./repo//%2E//a.ts"]) {
    assert.deepEqual(
      resolveMarkdownWorkspaceLink("file://" + path, {
        baseDir: "/repo/docs",
        workspaceRoot: "/repo",
      }),
      { absolutePath: "/repo/a.ts", relativePath: "a.ts", trailingSlash: false },
    );
  }
  assert.deepEqual(
    resolveMarkdownWorkspaceLink("file:///C:/repo//./docs//", {
      baseDir: "C:/repo",
      workspaceRoot: "C:/repo",
    }),
    { absolutePath: "C:/repo/docs/", relativePath: "docs", trailingSlash: true },
  );
});

test("unsafe or malformed file destinations never reach host stat or navigation", () => {
  for (const href of [
    "file://host" + docsDir,
    "file:////host/x",
    "file:///private/data",
    "file://user@localhost" + docsDir,
    ...["/../outside", "/%2e%2e/secret", "/foo%2fbar", "/%5Cevil", "/%00", "/%FF"].map(
      (path) => "file://" + workspaceRoot + path,
    ),
  ])
    assert.equal(
      tryHandleMarkdownWorkspaceLink(
        href,
        {
          openWorkspaceFileInNewTab: assert.fail,
          statHostTextFile: assert.fail,
          revealWorkspaceDirectory: assert.fail,
        },
        { baseDir: docsDir, workspaceRoot },
      ),
      false,
      href,
    );
});
