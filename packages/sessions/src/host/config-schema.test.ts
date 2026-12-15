import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "vitest";

import {
  assertSpiritConfigSchemaVersion,
  SpiritConfigSchemaError,
  SPIRIT_CONFIG_SCHEMA_VERSION,
} from "@spiritagent/config";

import { loadConfig, saveConfig, setSpiritDataDirOverride } from "./storage.js";
import {
  forgetWorkspaceRootCommand,
  type HostWorkspaceGitCommandContext,
} from "./host-workspace-git-commands.js";

test("assertSpiritConfigSchemaVersion rejects unsupported schemaVersion", () => {
  assert.throws(
    () => assertSpiritConfigSchemaVersion({ schemaVersion: 99 }),
    SpiritConfigSchemaError,
  );
});

async function withConfigFile(
  rawConfig: Record<string, unknown>,
  run: (config: Awaited<ReturnType<typeof loadConfig>>) => void | Promise<void>,
) {
  const dir = await mkdtemp(path.join(tmpdir(), "spirit-config-schema-"));
  setSpiritDataDirOverride(dir);
  try {
    await writeFile(
      path.join(dir, "config.json"),
      `${JSON.stringify(
        {
          schemaVersion: SPIRIT_CONFIG_SCHEMA_VERSION,
          providers: [],
          activeModel: { providerId: "", name: "" },
          ...rawConfig,
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    await run(await loadConfig());
  } finally {
    setSpiritDataDirOverride(undefined);
    await rm(dir, { recursive: true, force: true });
  }
}

test("loadConfig round-trips the permission allowlist block", async () => {
  const permission = {
    shell: { "git status": "allow" },
    read_file: { "/etc/hosts": "ask" },
  };
  await withConfigFile({ permission }, (config) => {
    assert.deepEqual(config.permission, permission);
  });
});

test("loadConfig drops a non-object permission value", async () => {
  await withConfigFile({ permission: "allow-everything" }, (config) => {
    assert.equal(config.permission, undefined);
  });
});

const fixtureProviderWithPreferences = (
  manualModels: unknown[],
  modelPreferences?: Record<string, unknown>,
) => ({
  id: "fixture",
  extensionId: "built-in/custom",
  provider: "custom",
  config: { protocol: "responses", baseUrl: "https://fixture.invalid/v1" },
  ...(manualModels.length > 0 ? { manualModels } : {}),
  ...(modelPreferences !== undefined ? { modelPreferences } : {}),
});

test("loadConfig fails fast on undeclared or malformed model fields", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "spirit-config-schema-"));
  setSpiritDataDirOverride(dir);
  try {
    await writeFile(
      path.join(dir, "config.json"),
      `${JSON.stringify(
        {
          schemaVersion: SPIRIT_CONFIG_SCHEMA_VERSION,
          providers: [
            fixtureProviderWithPreferences([{ name: "fixture-model-b" }], {
              "fixture-model-b": { serviceTier: 7 },
            }),
          ],
          activeModel: { providerId: "fixture", name: "fixture-model-b" },
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    // Invalid field values must surface as a schema error, never a silent rewrite.
    await assert.rejects(loadConfig(), SpiritConfigSchemaError);
  } finally {
    setSpiritDataDirOverride(undefined);
    await rm(dir, { recursive: true, force: true });
  }
});

test("saveConfig after loadConfig keeps serviceTier on disk", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "spirit-config-schema-"));
  setSpiritDataDirOverride(dir);
  try {
    await writeFile(
      path.join(dir, "config.json"),
      `${JSON.stringify(
        {
          schemaVersion: SPIRIT_CONFIG_SCHEMA_VERSION,
          providers: [
            fixtureProviderWithPreferences(
              [
                {
                  name: "fixture-model-a",
                  profile: { serviceTiers: [{ id: "default" }, { id: "flex" }] },
                },
              ],
              {
                "fixture-model-a": { serviceTier: "flex" },
              },
            ),
          ],
          activeModel: { providerId: "fixture", name: "fixture-model-a" },
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    const config = await loadConfig();
    await saveConfig(config);
    const written = JSON.parse(await readFile(path.join(dir, "config.json"), "utf8"));
    assert.equal(written.providers[0].modelPreferences["fixture-model-a"].serviceTier, "flex");
  } finally {
    setSpiritDataDirOverride(undefined);
    await rm(dir, { recursive: true, force: true });
  }
});

test("saveConfig preserves on-disk recentWorkspaces owned by daemon", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "spirit-config-recent-"));
  setSpiritDataDirOverride(dir);
  try {
    const configPath = path.join(dir, "config.json");
    await writeFile(
      configPath,
      `${JSON.stringify(
        {
          schemaVersion: SPIRIT_CONFIG_SCHEMA_VERSION,
          providers: [],
          activeModel: { providerId: "", name: "" },
          recentWorkspaces: ["/workspaces/alpha", "/volumes/unmounted-beta"],
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    const loaded = await loadConfig();
    // Simulate daemon updating config.json (e.g. forgetting alpha while keeping unmounted-beta).
    await writeFile(
      configPath,
      `${JSON.stringify(
        {
          schemaVersion: SPIRIT_CONFIG_SCHEMA_VERSION,
          providers: [],
          activeModel: { providerId: "", name: "" },
          recentWorkspaces: ["/volumes/unmounted-beta"],
        },
        null,
        2,
      )}\n`,
      "utf8",
    );

    // Client saves an unrelated config change with stale in-memory recentWorkspaces.
    await saveConfig({
      ...loaded,
      recentWorkspaces: ["/workspaces/alpha"],
      systemNotifications: false,
    });

    const written = JSON.parse(await readFile(configPath, "utf8"));
    assert.equal(written.systemNotifications, false);
    assert.deepEqual(written.recentWorkspaces, ["/volumes/unmounted-beta"]);
  } finally {
    setSpiritDataDirOverride(undefined);
    await rm(dir, { recursive: true, force: true });
  }
});

test("forgetWorkspaceRootCommand does not overwrite config.recentWorkspaces or resurrect forgotten workspaces", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "spirit-forget-ws-"));
  setSpiritDataDirOverride(dir);
  try {
    const forgottenPath = path.resolve(dir, "with-stored-session");
    const keptPath = path.resolve(dir, "kept-workspace");
    const configPath = path.join(dir, "config.json");
    await writeFile(
      configPath,
      `${JSON.stringify(
        {
          schemaVersion: SPIRIT_CONFIG_SCHEMA_VERSION,
          providers: [],
          activeModel: { providerId: "", name: "" },
          recentWorkspaces: [forgottenPath, keptPath],
        },
        null,
        2,
      )}\n`,
      "utf8",
    );

    const state = {
      workspaceRoot: keptPath,
      availableWorkspaces: [
        { path: forgottenPath, label: "with-stored-session" },
        { path: keptPath, label: "kept-workspace" },
      ],
      config: await loadConfig(),
      git: {} as never,
      ephemeralSessions: [],
    };
    const cleared: string[] = [];
    const ctx = {
      runSerialized: async <T>(work: () => Promise<T>) => work(),
      ensureInitialized: async () => {},
      requireState: () => state,
      clearCodeCompletionStateForWorkspace: (workspaceRoot: string) => {
        cleared.push(workspaceRoot);
      },
      forgetWorkspaceInDaemon: async (workspaceRoot: string) => {
        // Daemon removes workspaceRoot from config.json recentWorkspaces, while returning the
        // catalog union that still includes forgottenPath because a stored session references it.
        const onDisk = JSON.parse(await readFile(configPath, "utf8"));
        onDisk.recentWorkspaces = (onDisk.recentWorkspaces as string[]).filter(
          (entry) => entry !== workspaceRoot,
        );
        await writeFile(configPath, `${JSON.stringify(onDisk, null, 2)}\n`, "utf8");
        return [
          { path: forgottenPath, label: "with-stored-session" },
          { path: keptPath, label: "kept-workspace" },
        ];
      },
      buildSnapshot: () => ({ workspaceRoot: state.workspaceRoot }) as never,
    } as unknown as HostWorkspaceGitCommandContext;

    const priorRecentWorkspaces = state.config.recentWorkspaces;
    await forgetWorkspaceRootCommand(ctx, { workspaceRoot: forgottenPath });

    assert.deepEqual(cleared, [forgottenPath]);
    assert.deepEqual(state.availableWorkspaces, [
      { path: forgottenPath, label: "with-stored-session" },
      { path: keptPath, label: "kept-workspace" },
    ]);
    assert.equal(state.config.recentWorkspaces, priorRecentWorkspaces);

    // Subsequent unrelated saveConfig must not resurrect forgottenPath in config.json.
    await saveConfig({ ...state.config, trayIcon: false });
    const written = JSON.parse(await readFile(configPath, "utf8"));
    assert.equal(written.trayIcon, false);
    assert.deepEqual(written.recentWorkspaces, [keptPath]);
  } finally {
    setSpiritDataDirOverride(undefined);
    await rm(dir, { recursive: true, force: true });
  }
});
