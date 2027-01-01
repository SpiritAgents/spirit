import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";

import { configFilePath, SPIRIT_CONFIG_SCHEMA_VERSION } from "@spiritagent/config";
import { installPreparedExtensionDirectory } from "@spiritagent/extensions";
import { openSessionStore } from "@spiritagent/sessions/store/session-store";

import { DaemonExtensionRuntime } from "../src/extension-runtime.js";
import { HOST_METHODS, HostService, type HostCheckPermissionResult } from "../src/host-service.js";
import type { SessionManager } from "../src/session-manager.js";

function makeService(spiritDataDir: string): HostService {
  // host.checkPermission never touches the SessionManager dependency.
  return new HostService(spiritDataDir, undefined as unknown as SessionManager);
}

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "spirit-host-service-"));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function writeConfig(dir: string, permission: unknown): Promise<void> {
  await writeFile(
    configFilePath(dir),
    `${JSON.stringify({
      schemaVersion: SPIRIT_CONFIG_SCHEMA_VERSION,
      providers: [],
      permission,
    })}\n`,
    "utf8",
  );
}

async function check(
  service: HostService,
  params: Record<string, unknown>,
): Promise<HostCheckPermissionResult> {
  return (await service.handle("host.checkPermission", params)) as HostCheckPermissionResult;
}

test("HOST_METHODS does not expose keyring secrets or mutations", async () => {
  const service = makeService("/unused");
  for (const method of [
    "host.readKeyringSecret",
    "host.writeKeyringSecret",
    "host.deleteKeyringSecret",
    "host.writeProviderSecret",
    "host.deleteProviderSecret",
  ]) {
    assert.equal(HOST_METHODS.has(method), false, method);
    await assert.rejects(service.handle(method, {}), new RegExp(`unknown host method: ${method}`));
  }
});

test("host config and stored sessions stay isolated to each daemon data dir", async () => {
  await withTempDir(async (dir) => {
    const firstDir = join(dir, "first");
    const secondDir = join(dir, "second");
    const processDir = join(dir, "process");
    const previous = process.env.SPIRIT_DATA_DIR;
    process.env.SPIRIT_DATA_DIR = processDir;
    try {
      const first = makeService(firstDir);
      const second = makeService(secondDir);
      await Promise.all([first.handle("host.getConfig", {}), second.handle("host.getConfig", {})]);
      assert.equal(
        JSON.parse(await readFile(join(firstDir, "config.json"), "utf8")).schemaVersion,
        SPIRIT_CONFIG_SCHEMA_VERSION,
      );
      assert.equal(
        JSON.parse(await readFile(join(secondDir, "config.json"), "utf8")).schemaVersion,
        SPIRIT_CONFIG_SCHEMA_VERSION,
      );
      await assert.rejects(readFile(join(processDir, "config.json"), "utf8"), {
        code: "ENOENT",
      });

      for (const [dataDir, title] of [
        [firstDir, "Daemon chat"],
        [processDir, "Process chat"],
      ] as const) {
        const store = openSessionStore(dataDir);
        const id = randomUUID();
        store.createSession({ id, workspaceRoot: dir, title });
        store.updateSession(id, { initialized: true });
      }
      const stored = (await first.handle("session.listStored", {})) as Array<{
        displayName: string;
      }>;
      assert.deepEqual(
        stored.map((entry) => entry.displayName),
        ["Daemon chat"],
      );
    } finally {
      if (previous === undefined) {
        delete process.env.SPIRIT_DATA_DIR;
      } else {
        process.env.SPIRIT_DATA_DIR = previous;
      }
    }
  });
});

test("host.resolveActiveSkill resolves extension skills with base-name precedence", async () => {
  await withTempDir(async (dir) => {
    const spiritDataDir = join(dir, "data");
    const workspaceRoot = join(dir, "workspace");
    const preparedDirectoryPath = join(dir, "prepared");
    const baseSkillDir = join(workspaceRoot, ".spirit", "skills", "shared");
    await mkdir(baseSkillDir, { recursive: true });
    await writeFile(
      join(baseSkillDir, "SKILL.md"),
      "---\nname: shared\ndescription: Base skill\n---\nUse the base skill.\n",
    );
    await mkdir(join(preparedDirectoryPath, ".spirit"), { recursive: true });
    await writeFile(
      join(preparedDirectoryPath, "package.json"),
      JSON.stringify({ name: "fixture-skills", version: "0.0.1" }),
    );
    await writeFile(
      join(preparedDirectoryPath, ".spirit", "extension.json"),
      JSON.stringify({
        schemaVersion: 1,
        name: "fixture-skills",
        version: "0.0.1",
        sourceId: "personal",
        defaultLocale: "en-US",
        messages: {
          "en-US": {
            metadata: {
              displayName: "Fixture Skills",
              description: "Fixture extension skills.",
            },
            skills: {
              shared: { displayName: "Shared", summary: "Shared skill." },
              "extension-only": { displayName: "Extension Only", summary: "Extension skill." },
            },
          },
        },
        displayName: { message: "metadata.displayName" },
        description: { message: "metadata.description" },
        manifest: {
          supportedHosts: ["cli"],
          requestedCapabilities: ["skills"],
          contributes: {
            skills: [
              {
                name: "shared",
                displayName: { message: "skills.shared.displayName" },
                summary: { message: "skills.shared.summary" },
              },
              {
                name: "extension-only",
                displayName: { message: "skills.extension-only.displayName" },
                summary: { message: "skills.extension-only.summary" },
              },
            ],
          },
        },
      }),
    );
    for (const [name, description] of [
      ["shared", "Extension shadow"],
      ["extension-only", "Extension skill"],
    ] as const) {
      const skillDir = join(preparedDirectoryPath, "skills", name);
      await mkdir(skillDir, { recursive: true });
      await writeFile(
        join(skillDir, "SKILL.md"),
        `---\nname: ${name}\ndescription: ${description}\n---\nUse ${description}.\n`,
      );
    }
    await installPreparedExtensionDirectory({ spiritDataDir }, { preparedDirectoryPath });

    const service = makeService(spiritDataDir);
    const metadata = (await service.handle("host.loadCliMetadata", {
      workspaceRoot,
      hostKind: "cli",
    })) as {
      skillEntries: Array<{ enabled: boolean; source: { name: string }; content: string }>;
      extensionSkillEntries: Array<{ name: string; content: string }>;
    };
    assert.deepEqual(
      metadata.extensionSkillEntries.map((entry) => entry.name),
      ["extension-only"],
    );
    assert.equal(
      metadata.skillEntries.find((entry) => entry.source.name === "shared")?.content,
      "Use the base skill.",
    );
    const { content, ...extensionSkill } = metadata.extensionSkillEntries[0]!;
    assert.equal(content, "Use Extension skill.");
    const catalog = await service.handle("host.loadCliMetadata", {
      workspaceRoot,
      skillCatalogOnly: true,
    });
    assert.deepEqual(catalog, {
      skillEntries: metadata.skillEntries.map(({ enabled, source }) => ({ enabled, source })),
      extensionSkillEntries: [extensionSkill],
    });
    const shared = (await service.handle("host.resolveActiveSkill", {
      workspaceRoot,
      skill: { name: "shared" },
    })) as { scope: string; content: string };
    assert.equal(shared.scope, "workspace");
    assert.equal(shared.content, "Use the base skill.");
    const extension = (await service.handle("host.resolveActiveSkill", {
      workspaceRoot,
      skill: { name: "extension-only" },
    })) as { scope: string; content: string };
    assert.equal(extension.scope, "extension");
    assert.equal(extension.content, "Use Extension skill.");
  });
});

test("host.mcp infers workspace scope and prefers a same-named user server", async () => {
  await withTempDir(async (dir) => {
    const workspaceRoot = join(dir, "workspace");
    const workspaceConfigPath = join(workspaceRoot, ".spirit", "mcp.json");
    await mkdir(join(workspaceRoot, ".spirit"), { recursive: true });
    const server = {
      enabled: true,
      transport: { type: "stdio", command: "fixture" },
    };
    await writeFile(workspaceConfigPath, JSON.stringify({ servers: { fixture: server } }));
    const service = new HostService(dir, {
      mcpRegistry: {
        forWorkspace: () => ({}),
        refreshAllConfigs: async () => {},
      },
    } as unknown as SessionManager);

    await assert.rejects(
      service.handle("host.mcp", { workspaceRoot, action: "unknown", params: {} }),
      /unknown mcp action/u,
    );

    const workspaceToggle = (await service.handle("host.mcp", {
      workspaceRoot,
      action: "setMcpServerEnabled",
      params: { name: "fixture", enabled: false },
    })) as { path: string };
    assert.equal(workspaceToggle.path, workspaceConfigPath);
    assert.equal(
      JSON.parse(await readFile(workspaceConfigPath, "utf8")).servers.fixture.enabled,
      false,
    );

    const userConfigPath = join(dir, "mcp.json");
    await writeFile(userConfigPath, JSON.stringify({ servers: { fixture: server } }));
    const userToggle = (await service.handle("host.mcp", {
      workspaceRoot,
      action: "setMcpServerEnabled",
      params: { name: "fixture", enabled: true },
    })) as { path: string };
    assert.equal(userToggle.path, userConfigPath);
    assert.equal(JSON.parse(await readFile(userConfigPath, "utf8")).servers.fixture.enabled, true);
    assert.equal(
      JSON.parse(await readFile(workspaceConfigPath, "utf8")).servers.fixture.enabled,
      false,
    );
  });
});

test("host.checkPermission evaluates shell commands against config rules", async () => {
  await withTempDir(async (dir) => {
    await writeConfig(dir, { shell: { "git *": "allow", "rm -rf *": "deny" } });
    const service = makeService(dir);

    const allowed = await check(service, { domain: "shell", value: "git status" });
    assert.equal(allowed.verdict, "allow");
    assert.deepEqual(allowed.matched, { pattern: "git *", action: "allow" });
    assert.deepEqual(allowed.warnings, []);

    const denied = await check(service, { domain: "shell", value: "echo hi && rm -rf /" });
    assert.equal(denied.verdict, "deny");
    assert.deepEqual(denied.matched, { pattern: "rm -rf *", action: "deny" });

    const unmatched = await check(service, { domain: "shell", value: "make build" });
    assert.equal(unmatched.verdict, "ask");
    assert.equal(unmatched.matched, undefined);
  });
});

test("host.checkPermission resolves relative read_file paths against workspaceRoot", async () => {
  await withTempDir(async (dir) => {
    const workspaceRoot = join(dir, "workspace");
    await writeConfig(dir, { read_file: { ".env": "deny" } });
    const service = makeService(dir);

    const denied = await check(service, {
      domain: "read_file",
      value: ".env",
      workspaceRoot,
    });
    assert.equal(denied.verdict, "deny");
    assert.deepEqual(denied.matched, { pattern: ".env", action: "deny" });

    // Relative patterns never match a path outside the workspace.
    const outside = await check(service, {
      domain: "read_file",
      value: "/etc/hosts",
      workspaceRoot,
    });
    assert.equal(outside.verdict, "ask");
    assert.equal(outside.matched, undefined);
  });
});

test("host.checkPermission expands a leading ~ for read_file paths", async () => {
  await withTempDir(async (dir) => {
    await writeConfig(dir, { read_file: { [`${homedir()}/*`]: "allow" } });
    const service = makeService(dir);

    const result = await check(service, {
      domain: "read_file",
      value: "~/spirit-host-service-definitely-missing-file",
    });
    assert.equal(result.verdict, "allow");
    assert.deepEqual(result.matched, {
      pattern: `${homedir()}/*`,
      action: "allow",
    });
  });
});

test("host.checkPermission passes through config lint warnings", async () => {
  await withTempDir(async (dir) => {
    await writeConfig(dir, { shell: { ls: "maybe" } });
    const service = makeService(dir);

    const result = await check(service, { domain: "shell", value: "ls" });
    assert.equal(result.warnings.length, 1);
    assert.match(result.warnings[0]!, /invalid action/u);
    // The invalid rule is dropped at load time, so nothing matches.
    assert.equal(result.verdict, "ask");
    assert.equal(result.matched, undefined);
  });
});

async function writeRegistryFixture(
  root: string,
  name: string,
  entries: Array<Record<string, unknown>>,
): Promise<void> {
  const { mkdir } = await import("node:fs/promises");
  await mkdir(join(root, ".spirit"), { recursive: true });
  await writeFile(
    join(root, ".spirit", "marketplace.json"),
    `${JSON.stringify({ schemaVersion: 1, name, displayName: name, extensions: entries }, null, 2)}\n`,
    "utf8",
  );
  for (const entry of entries) {
    const entryName = (entry as { name: string }).name;
    const contentDir = join(root, "extensions", entryName);
    await mkdir(contentDir, { recursive: true });
    await writeFile(
      join(contentDir, "package.json"),
      `${JSON.stringify({ name: entryName, version: "0.0.0" }, null, 2)}\n`,
      "utf8",
    );
  }
}

function fixtureEntry(name: string, version: string): Record<string, unknown> {
  return {
    name,
    version,
    source: `./extensions/${name}`,
    defaultLocale: "en-US",
    messages: {
      "en-US": {
        metadata: { displayName: name, description: `${name} extension.` },
      },
    },
    displayName: { message: "metadata.displayName" },
    description: { message: "metadata.description" },
    manifest: { supportedHosts: ["desktop", "cli"] },
  };
}

test("marketplace source RPCs add, list, catalog, detail, install, update, remove", async () => {
  await withTempDir(async (dir) => {
    let refreshed = 0;
    const service = new HostService(dir, {
      refreshExtensions: async () => {
        refreshed += 1;
      },
    } as unknown as SessionManager);

    const registryDir = await mkdtemp(join(tmpdir(), "spirit-host-service-registry-"));
    try {
      await writeRegistryFixture(registryDir, "fixture-registry", [
        fixtureEntry("extension-alpha", "1.0.0"),
        fixtureEntry("extension-beta", "1.0.0"),
      ]);

      // add (locator is an absolute path here; clients resolve relative paths)
      const added = (await service.handle("host.addMarketplaceSource", {
        locator: registryDir,
      })) as { id: string; name: string; kind: string };
      assert.equal(added.name, "fixture-registry");
      assert.equal(added.kind, "local");

      // list includes built-in + personal + the added source
      const sources = (await service.handle("host.listMarketplaceSources", {})) as Array<{
        id: string;
        name: string;
        internal: boolean;
      }>;
      assert.deepEqual(
        sources.map((source) => source.name),
        ["built-in", "personal", "fixture-registry"],
      );
      assert.equal(sources[0]?.internal, true);
      assert.equal(sources[2]?.internal, false);

      // per-source catalog
      const catalog = (await service.handle("host.listMarketplaceCatalog", {
        hostKind: "desktop",
        sourceId: added.id,
      })) as {
        items: Array<{ id: string; name: string; installed: boolean }>;
      };
      assert.deepEqual(
        catalog.items.map((item) => item.id),
        [`${added.id}/extension-alpha`, `${added.id}/extension-beta`],
      );

      const omittedSourceCatalog = (await service.handle("host.listMarketplaceCatalog", {})) as {
        items: Array<{ id: string; name: string }>;
      };
      assert.equal(Array.isArray(omittedSourceCatalog), false);
      assert.ok(Array.isArray(omittedSourceCatalog.items));
      assert.ok(
        omittedSourceCatalog.items.some((item) => item.id === `${added.id}/extension-alpha`),
      );

      // merged catalog with explicit "all" sourceId returns the same { items } shape
      const allSourceCatalog = (await service.handle("host.listMarketplaceCatalog", {
        sourceId: "all",
      })) as {
        items: Array<{ id: string; name: string }>;
      };
      assert.ok(Array.isArray(allSourceCatalog.items));
      assert.ok(allSourceCatalog.items.some((item) => item.id === `${added.id}/extension-beta`));

      // install
      const installed = (await service.handle("host.installMarketplaceExtension", {
        hostKind: "desktop",
        name: "extension-alpha",
      })) as { status: string; extension: { id: string } };
      assert.equal(installed.status, "installed");
      assert.equal(installed.extension.id, `${added.id}/extension-alpha`);
      assert.ok(refreshed > 0);

      // bump the registry version, then update
      await writeRegistryFixture(registryDir, "fixture-registry", [
        fixtureEntry("extension-alpha", "1.1.0"),
        fixtureEntry("extension-beta", "1.0.0"),
      ]);
      const updated = (await service.handle("host.updateExtension", {
        hostKind: "desktop",
        id: `${added.id}/extension-alpha`,
      })) as { status: string; extension: { version: string } };
      assert.equal(updated.status, "updated");
      assert.equal(updated.extension.version, "1.1.0");

      // remove
      const removed = (await service.handle("host.removeMarketplaceSource", {
        name: "fixture-registry",
      })) as { name: string };
      assert.equal(removed.name, "fixture-registry");
      const after = (await service.handle("host.listMarketplaceSources", {})) as Array<unknown>;
      assert.equal(after.length, 2);
    } finally {
      await rm(registryDir, { recursive: true, force: true });
    }
  });
});

test("host.setExtensionEnabled still refreshes sessions when cascading dependent dispose throws", async () => {
  await withTempDir(async (dir) => {
    const preparedRoot = join(dir, "prepared");
    let refreshed = 0;
    const extensionRuntime = new DaemonExtensionRuntime({ spiritDataDir: dir });
    const service = new HostService(
      dir,
      {
        refreshExtensions: async () => {
          refreshed += 1;
        },
      } as unknown as SessionManager,
      undefined,
      { extensionRuntime },
    );

    const writePkg = async (
      name: string,
      manifest: Record<string, unknown>,
      mainCode: string,
    ): Promise<string> => {
      const pkgDir = join(preparedRoot, name);
      await mkdir(join(pkgDir, ".spirit"), { recursive: true });
      await writeFile(
        join(pkgDir, "package.json"),
        `${JSON.stringify({ name, version: "1.0.0", main: "index.mjs" }, null, 2)}\n`,
        "utf8",
      );
      await writeFile(
        join(pkgDir, ".spirit", "extension.json"),
        `${JSON.stringify(
          {
            schemaVersion: 1,
            name,
            version: "1.0.0",
            sourceId: "personal",
            defaultLocale: "en-US",
            messages: {
              "en-US": {
                metadata: { displayName: name, description: `${name} extension.` },
              },
            },
            displayName: { message: "metadata.displayName" },
            description: { message: "metadata.description" },
            manifest,
          },
          null,
          2,
        )}\n`,
        "utf8",
      );
      await writeFile(join(pkgDir, "index.mjs"), mainCode, "utf8");
      const installed = await extensionRuntime.manager.installPreparedDirectory({
        preparedDirectoryPath: pkgDir,
      });
      return installed.id;
    };

    try {
      const providerId = await writePkg(
        "srv-provider",
        { supportedHosts: ["desktop"], exports: { "srv.api": { version: "1.0.0" } } },
        `export function activate() { return { exports: { "srv.api": {} } }; }`,
      );
      const consumerId = await writePkg(
        "srv-consumer",
        { supportedHosts: ["desktop"], consumes: { "srv.api": "^1.0.0" } },
        `export function activate() { return { dispose() { throw new Error("cascade dispose boom"); } }; }`,
      );

      await extensionRuntime.manager.run({ id: consumerId, host: {} });
      await assert.rejects(
        () =>
          service.handle("host.setExtensionEnabled", {
            id: providerId,
            enabled: false,
          }),
        /cascade dispose boom/,
      );
      assert.equal(refreshed, 1);
    } finally {
      await extensionRuntime.dispose();
    }
  });
});

test("host.loadCliMetadata excludes workspace rules, skills, and hooks when workspaceBinding is none", async () => {
  await withTempDir(async (dir) => {
    const spiritDataDir = join(dir, "data");
    const fakeHomeWorkspace = join(dir, "home-as-workspace");
    await mkdir(join(spiritDataDir, "skills", "user-skill"), { recursive: true });
    await mkdir(join(fakeHomeWorkspace, ".spirit", "skills", "ws-skill"), { recursive: true });
    await writeFile(join(fakeHomeWorkspace, "AGENTS.md"), "# Home Workspace Rule\n", "utf8");
    await writeFile(
      join(fakeHomeWorkspace, ".spirit", "skills", "ws-skill", "SKILL.md"),
      "---\nname: ws-skill\ndescription: Workspace skill\n---\nWorkspace body.\n",
      "utf8",
    );
    await writeFile(
      join(spiritDataDir, "skills", "user-skill", "SKILL.md"),
      "---\nname: user-skill\ndescription: User skill\n---\nUser body.\n",
      "utf8",
    );
    await writeFile(
      join(fakeHomeWorkspace, ".spirit", "hooks.json"),
      JSON.stringify({
        version: 1,
        hooks: { sessionStart: [{ command: "./noop.sh" }] },
      }),
      "utf8",
    );

    const service = makeService(spiritDataDir);

    const noneMetadata = (await service.handle("host.loadCliMetadata", {
      workspaceRoot: fakeHomeWorkspace,
      workspaceBinding: "none",
    })) as {
      ruleEntries: Array<{ source: { scope: string } }>;
      skillEntries: Array<{ source: { scope: string; name: string } }>;
      hooksSummary: { sessionStart: number };
    };
    assert.ok(noneMetadata.ruleEntries.every((entry) => entry.source.scope !== "workspace"));
    assert.ok(noneMetadata.skillEntries.every((entry) => entry.source.scope !== "workspace"));
    assert.ok(noneMetadata.skillEntries.some((entry) => entry.source.name === "user-skill"));
    assert.equal(noneMetadata.hooksSummary.sessionStart, 0);

    const projectMetadata = (await service.handle("host.loadCliMetadata", {
      workspaceRoot: fakeHomeWorkspace,
      workspaceBinding: "project",
    })) as {
      ruleEntries: Array<{ source: { scope: string } }>;
      skillEntries: Array<{ source: { scope: string; name: string } }>;
      hooksSummary: { sessionStart: number };
    };
    assert.ok(projectMetadata.ruleEntries.some((entry) => entry.source.scope === "workspace"));
    assert.ok(projectMetadata.skillEntries.some((entry) => entry.source.name === "ws-skill"));
    assert.equal(projectMetadata.hooksSummary.sessionStart, 1);
  });
});
