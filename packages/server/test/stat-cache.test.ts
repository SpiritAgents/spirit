import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "vitest";

import { configFilePath, emptyModelRef, SPIRIT_CONFIG_SCHEMA_VERSION } from "@spiritagent/config";

import { readCurrentToken, rotateToken, tokenFilePath } from "../src/auth-token.js";
import { resolveDaemonUiLocale } from "../src/daemon-locale.js";
import { DaemonExtensionRuntime } from "../src/extension-runtime.js";
import { DaemonProviderRuntime } from "../src/provider-runtime.js";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

async function freshDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

describe("stat-cached daemon I/O (racy-stat guard)", () => {
  it("resolveDaemonUiLocale observes rapid same-size in-place overwrites and serves settled cache hits", async () => {
    const dir = await freshDir("spirit-locale-cache-");
    const cfgPath = configFilePath(dir);

    // Rapid same-length in-place writes within the racy-stat window must never return stale values.
    await writeFile(cfgPath, JSON.stringify({ uiLocale: "fr" }), "utf8");
    assert.equal(resolveDaemonUiLocale(dir), "fr");

    await writeFile(cfgPath, JSON.stringify({ uiLocale: "de" }), "utf8");
    assert.equal(resolveDaemonUiLocale(dir), "de");

    // Once mtime is settled beyond the racy window, subsequent reads hit cache and still detect later updates.
    const past = new Date(Date.now() - 5_000);
    await utimes(cfgPath, past, past);
    assert.equal(resolveDaemonUiLocale(dir), "de");
    assert.equal(resolveDaemonUiLocale(dir), "de");

    await writeFile(cfgPath, JSON.stringify({ uiLocale: "ja" }), "utf8");
    assert.equal(resolveDaemonUiLocale(dir), "ja");

    await rm(cfgPath);
    assert.ok(resolveDaemonUiLocale(dir).length > 0);
  });

  it("readCurrentToken invalidates on rotateToken and rapid same-size writes", async () => {
    const dir = await freshDir("spirit-token-cache-");
    const tokPath = tokenFilePath(dir);

    assert.equal(await readCurrentToken(dir), null);

    await writeFile(tokPath, "token-alpha-1111\n", "utf8");
    assert.equal(await readCurrentToken(dir), "token-alpha-1111");

    // Rapid same-size overwrite within racy window must not be masked by cache.
    await writeFile(tokPath, "token-bravo-2222\n", "utf8");
    assert.equal(await readCurrentToken(dir), "token-bravo-2222");

    // Settled file hits cache, then rotateToken invalidates immediately.
    const past = new Date(Date.now() - 5_000);
    await utimes(tokPath, past, past);
    assert.equal(await readCurrentToken(dir), "token-bravo-2222");

    const rotated = await rotateToken(dir);
    assert.notEqual(rotated, "token-bravo-2222");
    assert.equal(await readCurrentToken(dir), rotated);
  });

  it("DaemonProviderRuntime.readConfig returns cached object for settled files and reloads on modification", async () => {
    const dir = await freshDir("spirit-cfg-cache-");
    await mkdir(dir, { recursive: true });
    const extRuntime = new DaemonExtensionRuntime({ spiritDataDir: dir });
    const providerRuntime = new DaemonProviderRuntime({
      spiritDataDir: dir,
      extensionRuntime: extRuntime,
    });
    cleanups.push(async () => {
      await providerRuntime.dispose();
      await extRuntime.dispose();
    });

    assert.deepEqual(await providerRuntime.readConfig(), { kind: "missing" });

    const cfgPath = configFilePath(dir);
    const baseCfg = {
      schemaVersion: SPIRIT_CONFIG_SCHEMA_VERSION,
      providers: [],
      activeModel: emptyModelRef(),
    };
    await writeFile(cfgPath, JSON.stringify({ ...baseCfg, uiLocale: "en-US" }), "utf8");
    const r1 = await providerRuntime.readConfig();
    assert.equal(r1.kind, "extension");

    // Rapid same-size overwrite inside racy window must be observed immediately.
    await writeFile(cfgPath, JSON.stringify({ ...baseCfg, uiLocale: "fr-FR" }), "utf8");
    const r2 = await providerRuntime.readConfig();
    assert.equal(r2.kind, "extension");
    assert.equal((r2.config as Record<string, unknown>)["uiLocale"], "fr-FR");

    // Settled file returns the exact cached object reference across reads.
    const past = new Date(Date.now() - 5_000);
    await utimes(cfgPath, past, past);
    const settled1 = await providerRuntime.readConfig();
    const settled2 = await providerRuntime.readConfig();
    assert.equal(settled1.kind, "extension");
    assert.equal(settled2.kind, "extension");
    assert.equal(settled1.config, settled2.config);
    assert.equal(Object.isFrozen(settled1.config), true);
    assert.equal(Object.isFrozen(settled1.config.providers), true);
    assert.throws(() => {
      (settled1.config.providers as unknown[]).push({ id: "mutated" });
    }, TypeError);

    // Modifying the file invalidates the cached reference.
    await writeFile(cfgPath, JSON.stringify({ ...baseCfg, uiLocale: "de-DE" }), "utf8");
    const updated = await providerRuntime.readConfig();
    assert.equal(updated.kind, "extension");
    assert.notEqual(updated.config, settled1.config);
    assert.equal((updated.config as Record<string, unknown>)["uiLocale"], "de-DE");
  });
});
