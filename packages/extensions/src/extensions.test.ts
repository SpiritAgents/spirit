import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";

import {
  collectEnabledExtensionInstructionContributions,
  collectHostedMcpServerTargets,
  createHostExtensionManager,
  installPreparedExtensionDirectory,
} from "./index.js";
import { localizedTestPackage } from "@spiritagent/extension-toolkit/test-localization";

const TOGGLE_EVENTS_GLOBAL = "__spiritExtensionToggleDemoEvents";

type ToggleDemoFixture = {
  spiritDataDir: string;
  preparedRoot: string;
  extensionId: string;
};

/** Write an install-dir-layout extension: pure npm package.json + `.spirit/extension.json`. */
async function writeExtensionDumpPackage(
  packageDir: string,
  options: {
    name: string;
    displayName: string;
    sourceId?: string;
    version?: string;
    main?: string;
    manifest: Record<string, unknown>;
  },
  files?: Record<string, string>,
): Promise<void> {
  await mkdir(packageDir, { recursive: true });
  await writeFile(
    join(packageDir, "package.json"),
    `${JSON.stringify(
      {
        name: options.name,
        version: options.version ?? "0.0.1",
        ...(options.main ? { main: options.main } : {}),
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  const dump = {
    schemaVersion: 1,
    name: options.name,
    version: options.version ?? "0.0.1",
    sourceId: options.sourceId ?? "personal",
    ...localizedTestPackage(
      options.displayName,
      `${options.displayName} extension.`,
      options.manifest,
    ),
  };
  await mkdir(join(packageDir, ".spirit"), { recursive: true });
  await writeFile(
    join(packageDir, ".spirit", "extension.json"),
    `${JSON.stringify(dump, null, 2)}\n`,
    "utf8",
  );
  for (const [relativePath, content] of Object.entries(files ?? {})) {
    const target = join(packageDir, relativePath);
    await mkdir(join(target, ".."), { recursive: true });
    await writeFile(target, content, "utf8");
  }
}

async function installToggleDemoFixture(): Promise<ToggleDemoFixture> {
  const spiritDataDir = await mkdtemp(join(tmpdir(), "spirit-ext-toggle-data-"));
  const preparedRoot = await mkdtemp(join(tmpdir(), "spirit-ext-toggle-prepared-"));
  const packageDir = join(preparedRoot, "toggle-demo");
  await writeExtensionDumpPackage(packageDir, {
    name: "extension-toggle-demo",
    displayName: "Toggle demo",
    main: "index.js",
    manifest: {
      supportedHosts: ["desktop"],
      activationEvents: ["onStartup"],
      requestedCapabilities: ["system-prompt"],
    },
  });
  await writeFile(
    join(packageDir, "index.js"),
    `export function activate() {
  return {
    systemPrompt: "fixture prompt",
    onEvent() {
      globalThis.${TOGGLE_EVENTS_GLOBAL} = (globalThis.${TOGGLE_EVENTS_GLOBAL} ?? 0) + 1;
    },
  };
}
`,
    "utf8",
  );

  const installed = await installPreparedExtensionDirectory(
    { spiritDataDir, hostKind: "desktop" },
    { preparedDirectoryPath: packageDir },
  );
  return { spiritDataDir, preparedRoot, extensionId: installed.id };
}

async function cleanupFixture(fixture: ToggleDemoFixture): Promise<void> {
  await rm(fixture.spiritDataDir, { recursive: true, force: true });
  await rm(fixture.preparedRoot, { recursive: true, force: true });
}

function readToggleEventCount(): number {
  return (globalThis as Record<string, unknown>)[TOGGLE_EVENTS_GLOBAL] as number;
}

test("extensions are enabled by default and setEnabled persists per-host overrides", async () => {
  const fixture = await installToggleDemoFixture();
  try {
    assert.equal(fixture.extensionId, "personal/extension-toggle-demo");
    const manager = createHostExtensionManager({
      spiritDataDir: fixture.spiritDataDir,
      hostKind: "desktop",
    });

    const initially = await manager.list();
    assert.equal(initially.find((item) => item.id === fixture.extensionId)?.enabled, true);

    await manager.setEnabled(fixture.extensionId, false);
    const disabled = await manager.list();
    assert.equal(disabled.find((item) => item.id === fixture.extensionId)?.enabled, false);
    const stateRaw = JSON.parse(
      await readFile(join(fixture.spiritDataDir, "extensions", "extensions-state.json"), "utf8"),
    ) as { enabledOverrides?: Record<string, boolean> };
    assert.equal(stateRaw.enabledOverrides?.[fixture.extensionId], false);

    await manager.setEnabled(fixture.extensionId, true);
    const reenabled = await manager.list();
    assert.equal(reenabled.find((item) => item.id === fixture.extensionId)?.enabled, true);
    const prunedRaw = JSON.parse(
      await readFile(join(fixture.spiritDataDir, "extensions", "extensions-state.json"), "utf8"),
    ) as { enabledOverrides?: Record<string, boolean> };
    assert.equal(fixture.extensionId in (prunedRaw.enabledOverrides ?? {}), false);

    await assert.rejects(
      () => manager.setEnabled("personal/extension-missing", false),
      /Extension not found/,
    );
  } finally {
    await cleanupFixture(fixture);
  }
});

test("disabled extensions contribute no prompts, events, or runs", async () => {
  const fixture = await installToggleDemoFixture();
  try {
    (globalThis as Record<string, unknown>)[TOGGLE_EVENTS_GLOBAL] = 0;
    const manager = createHostExtensionManager({
      spiritDataDir: fixture.spiritDataDir,
      hostKind: "desktop",
    });
    const host = {};

    assert.equal((await manager.collectSystemPromptContributions({ host })).length, 1);
    await manager.dispatchEvent({ event: { type: "onStartup" }, host });
    assert.equal(readToggleEventCount(), 1);
    await manager.run({ id: fixture.extensionId, host });

    await manager.setEnabled(fixture.extensionId, false);

    assert.equal((await manager.collectSystemPromptContributions({ host })).length, 0);
    await manager.dispatchEvent({ event: { type: "onStartup" }, host });
    assert.equal(readToggleEventCount(), 1);
    await assert.rejects(
      () => manager.run({ id: fixture.extensionId, host }),
      /The extension is disabled/,
    );

    await manager.setEnabled(fixture.extensionId, true);
    await manager.dispatchEvent({ event: { type: "onStartup" }, host });
    assert.equal(readToggleEventCount(), 2);
  } finally {
    await cleanupFixture(fixture);
  }
});

const VALID_MCP_JSON = `${JSON.stringify(
  {
    servers: {
      docs: {
        transport: { type: "stdio", command: "echo" },
      },
    },
  },
  null,
  2,
)}\n`;

const VALID_HOOKS_JSON = `${JSON.stringify(
  {
    version: 1,
    hooks: {
      sessionStart: [{ command: "hooks/session-start.sh" }],
    },
  },
  null,
  2,
)}\n`;

const VALID_RULE_MD = "# Extension rules\n\nFollow the bundled extension rules.\n";

const VALID_SKILL_MD = `---
name: demo-skill
description: A bundled demo skill.
---

Do the demo skill.
`;

const MCP_DECLARATION = [
  {
    name: "docs",
    displayName: { message: "mcp.example.displayName" },
    transport: "stdio",
  },
];
const HOOKS_DECLARATION = [
  { event: "sessionStart", displayName: { message: "hooks.sessionStart.displayName" } },
];
const SKILLS_DECLARATION = [
  {
    name: "demo-skill",
    displayName: { message: "skills.demo-skill.displayName" },
    summary: { message: "skills.demo-skill.summary" },
  },
];
const RULES_DECLARATION = {
  displayName: { message: "rules.displayName" },
  summary: { message: "rules.summary" },
};

async function writeMinimalExtensionPackage(
  packageDir: string,
  manifest: Record<string, unknown>,
  files?: Record<string, string>,
): Promise<void> {
  await writeExtensionDumpPackage(
    packageDir,
    {
      name: "instruction-contribution-demo",
      displayName: "Instruction contribution demo",
      manifest: {
        supportedHosts: ["desktop"],
        ...manifest,
      },
    },
    files,
  );
}

test("undeclared instruction files are ignored and declared files install", async () => {
  const spiritDataDir = await mkdtemp(join(tmpdir(), "spirit-ext-contrib-data-"));
  const preparedRoot = await mkdtemp(join(tmpdir(), "spirit-ext-contrib-prepared-"));
  try {
    const undeclaredDir = join(preparedRoot, "undeclared");
    await writeMinimalExtensionPackage(
      undeclaredDir,
      {},
      {
        "mcp.json": VALID_MCP_JSON,
        "hooks.json": VALID_HOOKS_JSON,
        "AGENTS.md": VALID_RULE_MD,
        "skills/demo-skill/SKILL.md": VALID_SKILL_MD,
      },
    );
    const undeclared = await installPreparedExtensionDirectory(
      { spiritDataDir, hostKind: "desktop" },
      { preparedDirectoryPath: undeclaredDir },
    );
    assert.equal(undeclared.manifest.contributes?.mcp, undefined);
    assert.equal(undeclared.manifest.contributes?.hooks, undefined);
    assert.equal(undeclared.manifest.contributes?.skills, undefined);
    assert.equal(undeclared.manifest.contributes?.rules, undefined);

    const declaredDir = join(preparedRoot, "declared");
    await writeMinimalExtensionPackage(
      declaredDir,
      {
        requestedCapabilities: ["mcp", "hooks", "skills", "rules"],
        contributes: {
          mcp: MCP_DECLARATION,
          hooks: HOOKS_DECLARATION,
          skills: SKILLS_DECLARATION,
          rules: RULES_DECLARATION,
        },
      },
      {
        "mcp.json": VALID_MCP_JSON,
        "hooks.json": VALID_HOOKS_JSON,
        "AGENTS.md": VALID_RULE_MD,
        "skills/demo-skill/SKILL.md": VALID_SKILL_MD,
      },
    );
    const declared = await installPreparedExtensionDirectory(
      { spiritDataDir, hostKind: "desktop" },
      {
        preparedDirectoryPath: declaredDir,
        replaceExisting: true,
      },
    );
    assert.equal(declared.manifest.contributes?.mcp?.length, 1);
    assert.equal(declared.manifest.contributes?.hooks?.length, 1);
    assert.equal(declared.manifest.contributes?.skills?.length, 1);
    assert.equal(declared.manifest.contributes?.rules?.displayName, "Demo Rules");
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(preparedRoot, { recursive: true, force: true });
  }
});

test("desktop views-only contributions parse and reject illegal view paths", async () => {
  const spiritDataDir = await mkdtemp(join(tmpdir(), "spirit-ext-views-data-"));
  const preparedRoot = await mkdtemp(join(tmpdir(), "spirit-ext-views-prepared-"));
  try {
    const viewsOnlyDir = join(preparedRoot, "views-only");
    await writeMinimalExtensionPackage(
      viewsOnlyDir,
      {
        requestedCapabilities: ["ui"],
        contributes: {
          ui: {
            views: [{ id: "enable", path: "ui/enable.html", title: "Enable", width: 480 }],
          },
        },
      },
      {
        "ui/enable.html": "<!doctype html><html><body>Enable</body></html>\n",
      },
    );
    const installed = await installPreparedExtensionDirectory(
      { spiritDataDir, hostKind: "desktop" },
      { preparedDirectoryPath: viewsOnlyDir },
    );
    assert.deepEqual(installed.manifest.contributes?.ui, {
      views: [{ id: "enable", path: "ui/enable.html", title: "Enable", width: 480 }],
    });

    const sourcePathDir = join(preparedRoot, "tsx-path");
    await writeMinimalExtensionPackage(sourcePathDir, {
      requestedCapabilities: ["ui"],
      contributes: {
        ui: { views: [{ id: "enable", path: "ui/enable.tsx" }] },
      },
    });
    await assert.rejects(
      () =>
        installPreparedExtensionDirectory(
          { spiritDataDir, hostKind: "desktop" },
          { preparedDirectoryPath: sourcePathDir },
        ),
      /\.html page/,
    );

    const duplicateDir = join(preparedRoot, "duplicate-id");
    await writeMinimalExtensionPackage(duplicateDir, {
      requestedCapabilities: ["ui"],
      contributes: {
        ui: {
          views: [
            { id: "enable", path: "ui/a.html" },
            { id: "enable", path: "ui/b.html" },
          ],
        },
      },
    });
    await assert.rejects(
      () =>
        installPreparedExtensionDirectory(
          { spiritDataDir, hostKind: "desktop" },
          { preparedDirectoryPath: duplicateDir },
        ),
      /duplicate view id/,
    );
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(preparedRoot, { recursive: true, force: true });
  }
});

test("WebView events activate the owning backend handler", async () => {
  const spiritDataDir = await mkdtemp(join(tmpdir(), "spirit-ext-web-view-data-"));
  const preparedRoot = await mkdtemp(join(tmpdir(), "spirit-ext-web-view-prepared-"));
  const eventKey = "__spiritExtensionWebViewEvent";
  try {
    const packageDir = join(preparedRoot, "web-view-events");
    await writeExtensionDumpPackage(
      packageDir,
      {
        name: "web-view-events",
        displayName: "WebView events",
        main: "index.mjs",
        manifest: {
          supportedHosts: ["desktop"],
          requestedCapabilities: ["ui", "desktop-webview-display", "desktop-webview-control"],
          contributes: {
            ui: {
              tabs: [
                {
                  id: "browser",
                  name: "Browser",
                  path: "browser.html",
                  icon: { type: "spirit", name: "globe" },
                },
              ],
            },
          },
        },
      },
      {
        "index.mjs": `export function activate() {}
export function onWebViewEvent(event) {
  globalThis.${eventKey} = {
    viewId: event.state.viewId,
    url: event.state.url,
  };
}
`,
      },
    );
    const manager = createHostExtensionManager({ spiritDataDir, hostKind: "desktop" });
    const installed = await manager.installPreparedDirectory({ preparedDirectoryPath: packageDir });
    await manager.dispatchWebViewEvent({
      event: {
        extensionId: installed.id,
        contributionId: "browser",
        instanceId: "instance-1",
        state: {
          viewId: "view-1",
          url: "http://127.0.0.1:4173",
          title: "Fixture",
          isLoading: false,
          canGoBack: false,
          canGoForward: false,
        },
      },
      host: { marker: "bound" },
    });
    assert.deepEqual((globalThis as Record<string, unknown>)[eventKey], {
      viewId: "view-1",
      url: "http://127.0.0.1:4173",
    });
  } finally {
    delete (globalThis as Record<string, unknown>)[eventKey];
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(preparedRoot, { recursive: true, force: true });
  }
});

test("extension-transport MCP servers are collected and created from the activated backend", async () => {
  const spiritDataDir = await mkdtemp(join(tmpdir(), "spirit-ext-hosted-mcp-data-"));
  const preparedRoot = await mkdtemp(join(tmpdir(), "spirit-ext-hosted-mcp-prepared-"));
  try {
    const packageDir = join(preparedRoot, "hosted-mcp");
    await writeExtensionDumpPackage(
      packageDir,
      {
        name: "hosted-mcp",
        displayName: "Hosted MCP",
        main: "index.mjs",
        manifest: {
          supportedHosts: ["desktop"],
          requestedCapabilities: ["mcp"],
          contributes: {
            mcp: [{ name: "notes", displayName: "Notes", transport: "extension" }],
          },
        },
      },
      {
        "mcp.json": JSON.stringify({
          servers: { notes: { transport: { type: "extension", extensionId: "spoofed" } } },
        }),
        "index.mjs": `export function activate() {
          return {
            mcpServers: {
              notes: ({ host }) => ({
                host: host.marker,
                async connect() {},
                async close() {},
              }),
            },
          };
        }
`,
      },
    );
    const manager = createHostExtensionManager({ spiritDataDir, hostKind: "desktop" });
    const installed = await manager.installPreparedDirectory({ preparedDirectoryPath: packageDir });
    assert.deepEqual(collectHostedMcpServerTargets(await manager.list()), [
      { extensionId: installed.id, server: "notes" },
    ]);

    const server = (await manager.createMcpServer({
      extensionId: installed.id,
      server: "notes",
      host: {
        forExtension(extensionId: string) {
          return { marker: `bound:${extensionId}` };
        },
      },
    })) as unknown as { host: string };
    assert.equal(server.host, `bound:${installed.id}`);
    await assert.rejects(
      manager.createMcpServer({ extensionId: installed.id, server: "missing", host: {} }),
      /does not host the MCP server/,
    );

    // The collected config names the installed extension, not what mcp.json claims.
    const contributions = await collectEnabledExtensionInstructionContributions(
      await manager.list(),
    );
    assert.deepEqual(contributions.mcp.servers.notes?.transport, {
      type: "extension",
      extensionId: installed.id,
      server: "notes",
    });
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(preparedRoot, { recursive: true, force: true });
  }
});
