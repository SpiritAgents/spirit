import assert from "node:assert/strict";

import type {
  SpiritDesktopActionHost,
  SpiritExtensionContext,
  SpiritExtensionMcpServerContext,
} from "@spiritagent/extension-sdk";
import { test } from "vitest";

import { activate } from "./extension.js";
import {
  deriveWorkspaceDisplayName,
  formatMoveWorkspaceApproval,
  resources,
  resolveSpiritLocale,
} from "./locales.js";
import { SPIRIT_MCP_SERVER_NAME } from "./mcp/spirit-mcp-server.js";

function fakeHost(): SpiritDesktopActionHost {
  return {
    workspaces: {
      list: async () => [],
      onChange: () => () => {},
    },
    sessions: {
      get: async () => undefined,
      moveWorkspace: async () => {
        throw new Error("not implemented");
      },
    },
  } as unknown as SpiritDesktopActionHost;
}

test("activate registers the spirit MCP server factory", () => {
  const host = fakeHost();
  const abortController = new AbortController();
  const context = {
    extension: {
      id: "built-in/spirit",
      name: "spirit",
      version: "1.0.0",
      directoryPath: "/extensions/built-in/spirit",
      manifestPath: "/extensions/built-in/spirit/.spirit/extension.json",
      main: "index.mjs",
    },
    product: { name: "Spirit" },
    locale: "en-US",
    host,
    contributionPoints: {
      list: () => [],
      onDidChange: () => () => {},
      getDefinition: () => undefined,
      listDefinitions: () => [],
    },
    apis: {} as SpiritExtensionContext["apis"],
    signal: abortController.signal,
    log: () => {},
    settings: {} as SpiritExtensionContext["settings"],
    secrets: {} as SpiritExtensionContext["secrets"],
  } satisfies SpiritExtensionContext;

  const activated = activate(context);
  assert.equal(typeof activated.mcpServers[SPIRIT_MCP_SERVER_NAME], "function");

  const mcpContext: SpiritExtensionMcpServerContext = {
    host,
    product: { name: "Spirit" },
    locale: "en-US",
    signal: abortController.signal,
  };
  const server = activated.mcpServers[SPIRIT_MCP_SERVER_NAME]!(mcpContext);
  assert.equal(typeof server.connect, "function");
  assert.equal(typeof server.close, "function");
  activated.dispose();
});

test("all 11 locale files resolve and interpolate product.name and workspace", () => {
  const expectedLocales = [
    "en-US",
    "zh-Hans-CN",
    "zh-Hant-TW",
    "ja",
    "ko",
    "de",
    "fr",
    "es",
    "pt-BR",
    "ru",
    "ar",
  ];
  assert.deepEqual(Object.keys(resources).sort(), [...expectedLocales].sort());
  assert.equal(resolveSpiritLocale("zh_TW"), "zh-Hant-TW");
  assert.equal(resolveSpiritLocale("zh-CN"), "zh-Hans-CN");
  assert.equal(resolveSpiritLocale("en-GB"), "en-US");
  assert.equal(resolveSpiritLocale("pt-PT"), "pt-BR");
  assert.equal(resolveSpiritLocale("unknown"), "en-US");

  for (const locale of expectedLocales) {
    const moveTitle = formatMoveWorkspaceApproval(locale, "Acme", {
      kind: "workspace",
      workspaceRoot: "/repos/alpha",
    });
    assert.ok(moveTitle.includes("Acme"), `${locale} moveTitle missing product.name`);
    assert.ok(moveTitle.includes("alpha"), `${locale} moveTitle missing workspace display name`);
    assert.ok(
      !moveTitle.includes("/repos/alpha"),
      `${locale} moveTitle must display workspace name instead of full path`,
    );
    assert.ok(!moveTitle.includes("{{"), `${locale} moveTitle has unresolved placeholder`);

    const noneTitle = formatMoveWorkspaceApproval(locale, "Acme", { kind: "none" });
    assert.ok(noneTitle.includes("Acme"), `${locale} noneTitle missing product.name`);
    assert.ok(!noneTitle.includes("{{"), `${locale} noneTitle has unresolved placeholder`);
  }
});

test("deriveWorkspaceDisplayName extracts directory names across POSIX, Windows, trailing slashes, and roots", () => {
  // POSIX paths and trailing slashes.
  assert.equal(deriveWorkspaceDisplayName("/Users/dev/projects/spirit"), "spirit");
  assert.equal(deriveWorkspaceDisplayName("/Users/dev/projects/spirit/"), "spirit");
  assert.equal(deriveWorkspaceDisplayName("/Users/dev/projects/spirit///"), "spirit");
  assert.equal(deriveWorkspaceDisplayName("  /repos/alpha/  "), "alpha");

  // POSIX root.
  assert.equal(deriveWorkspaceDisplayName("/"), "/");
  assert.equal(deriveWorkspaceDisplayName("///"), "/");

  // Windows paths, trailing backslashes, forward slashes, and UNC paths.
  assert.equal(deriveWorkspaceDisplayName("C:\\Users\\dev\\projects\\spirit"), "spirit");
  assert.equal(deriveWorkspaceDisplayName("C:\\Users\\dev\\projects\\spirit\\"), "spirit");
  assert.equal(deriveWorkspaceDisplayName("C:\\Users\\dev\\projects\\spirit\\\\"), "spirit");
  assert.equal(deriveWorkspaceDisplayName("C:/Users/dev/projects/spirit/"), "spirit");
  assert.equal(deriveWorkspaceDisplayName("\\\\server\\share\\spirit"), "spirit");
  assert.equal(deriveWorkspaceDisplayName("\\\\server\\share\\spirit\\"), "spirit");

  // Windows drive roots.
  assert.equal(deriveWorkspaceDisplayName("C:\\"), "C:/");
  assert.equal(deriveWorkspaceDisplayName("C:/"), "C:/");
  assert.equal(deriveWorkspaceDisplayName("c:\\\\"), "c:/");

  // Bare names and empty strings.
  assert.equal(deriveWorkspaceDisplayName("spirit"), "spirit");
  assert.equal(deriveWorkspaceDisplayName(""), "");
  assert.equal(deriveWorkspaceDisplayName("   "), "");

  // Format approval titles across path edge cases and "none".
  assert.equal(
    formatMoveWorkspaceApproval("en-US", "Spirit", {
      kind: "workspace",
      workspaceRoot: "C:\\Users\\dev\\projects\\beta\\",
    }),
    "Allow Spirit to move this session to beta?",
  );
  assert.equal(
    formatMoveWorkspaceApproval("en-US", "Spirit", {
      kind: "workspace",
      workspaceRoot: "/",
    }),
    "Allow Spirit to move this session to /?",
  );
  assert.equal(
    formatMoveWorkspaceApproval("en-US", "Spirit", {
      kind: "workspace",
      workspaceRoot: "C:\\",
    }),
    "Allow Spirit to move this session to C:/?",
  );
  assert.equal(
    formatMoveWorkspaceApproval("en-US", "Spirit", { kind: "none" }),
    "Allow Spirit to move this session to No Workspace?",
  );
});
