import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "vitest";

import { connectOrSpawnServer } from "../../server/src/client.js";
import { listInstances } from "../../server/src/instance-registry.js";

const entryPath = fileURLToPath(new URL("../dist/entry.js", import.meta.url));
const devEntryPath = fileURLToPath(new URL("../dist/dev-entry.js", import.meta.url));
const ENTRY_STARTUP_TIMEOUT_MS = 30_000;
const ENTRY_TEST_TIMEOUT_MS = 60_000;

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const port = address.port;
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  return port;
}

async function writeConfig(dataDir: string, enabled: boolean, port: number): Promise<void> {
  await writeFile(
    join(dataDir, "config.json"),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        providers: [],
        activeModel: { providerId: "", name: "" },
        webHost: {
          enabled,
          host: "127.0.0.1",
          port,
          devices: [],
          hasCompletedPairing: false,
        },
      },
      null,
      2,
    )}\n`,
  );
}

function startEntry(dataDir: string, port: number, entry = entryPath): ChildProcess {
  return spawn(process.execPath, [entry, "serve"], {
    env: {
      ...process.env,
      SPIRIT_DATA_DIR: dataDir,
      SPIRIT_SERVER_DATA_DIR: dataDir,
      SPIRIT_WEB_HOST: "127.0.0.1",
      SPIRIT_WEB_PORT: String(port),
    },
    stdio: ["ignore", "ignore", "inherit"],
  });
}

async function waitForExit(
  child: ChildProcess,
  timeoutMs = ENTRY_STARTUP_TIMEOUT_MS,
): Promise<number | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const [code] = (await Promise.race([
      once(child, "exit"),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Workbench did not exit")), timeoutMs);
      }),
    ])) as [number | null];
    return code;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function waitForPidExit(pid: number, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0);
    } catch {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

async function cleanup(dataDir: string, child?: ChildProcess): Promise<void> {
  child?.kill("SIGTERM");
  const instances = await listInstances(dataDir);
  for (const instance of instances) {
    try {
      process.kill(instance.pid, "SIGTERM");
    } catch {
      // The daemon may already have exited.
    }
  }
  await Promise.all(instances.map((instance) => waitForPidExit(instance.pid)));
  await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

async function waitForHostAvailability(dataDir: string, expected: boolean): Promise<boolean> {
  const deadline = Date.now() + ENTRY_STARTUP_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const { client } = await connectOrSpawnServer({
      dataDir,
      connectTimeoutMs: ENTRY_STARTUP_TIMEOUT_MS,
    });
    const state = await client.call<{ hostAvailable: boolean }>("remote.getState");
    client.close();
    if (state.hostAvailable === expected) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}

test(
  "disabled configuration exits before opening the Workbench listener",
  { timeout: ENTRY_TEST_TIMEOUT_MS },
  async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "workbench-disabled-entry-"));
    const port = await freePort();
    await writeConfig(dataDir, false, port);
    const child = startEntry(dataDir, port);
    try {
      assert.equal(await waitForExit(child), 0);
    } finally {
      await cleanup(dataDir, child);
    }
  },
);

test(
  "disabling Remote Control stops an enabled Workbench process",
  { timeout: ENTRY_TEST_TIMEOUT_MS },
  async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "workbench-enabled-entry-"));
    const port = await freePort();
    await writeConfig(dataDir, true, port);
    const child = startEntry(dataDir, port);
    try {
      const deadline = Date.now() + ENTRY_STARTUP_TIMEOUT_MS;
      let available = false;
      while (Date.now() < deadline && !available) {
        const { client } = await connectOrSpawnServer({
          dataDir,
          connectTimeoutMs: ENTRY_STARTUP_TIMEOUT_MS,
        });
        const state = await client.call<{ hostAvailable: boolean }>("remote.getState");
        client.close();
        available = state.hostAvailable;
        if (!available) await new Promise((resolve) => setTimeout(resolve, 100));
      }
      assert.equal(available, true);
      const { client } = await connectOrSpawnServer({
        dataDir,
        connectTimeoutMs: ENTRY_STARTUP_TIMEOUT_MS,
      });
      await client.call("remote.disable");
      client.close();
      assert.equal(await waitForExit(child), 0);
    } finally {
      await cleanup(dataDir, child);
    }
  },
);

test(
  "development entry starts with disabled configuration",
  { timeout: ENTRY_TEST_TIMEOUT_MS },
  async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "workbench-dev-entry-"));
    const port = await freePort();
    await writeConfig(dataDir, false, port);
    const child = startEntry(dataDir, port, devEntryPath);
    try {
      const deadline = Date.now() + ENTRY_STARTUP_TIMEOUT_MS;
      let available = false;
      while (Date.now() < deadline && !available) {
        const { client } = await connectOrSpawnServer({
          dataDir,
          connectTimeoutMs: ENTRY_STARTUP_TIMEOUT_MS,
        });
        const state = await client.call<{ hostAvailable: boolean }>("remote.getState");
        client.close();
        available = state.hostAvailable;
        if (!available) await new Promise((resolve) => setTimeout(resolve, 100));
      }
      assert.equal(available, true);
      const { client: disableClient } = await connectOrSpawnServer({
        dataDir,
        connectTimeoutMs: ENTRY_STARTUP_TIMEOUT_MS,
      });
      await disableClient.call("remote.disable");
      disableClient.close();
      assert.equal(await waitForHostAvailability(dataDir, false), true);
      assert.equal(child.exitCode, null);

      const { client: enableClient } = await connectOrSpawnServer({
        dataDir,
        connectTimeoutMs: ENTRY_STARTUP_TIMEOUT_MS,
      });
      await enableClient.call("remote.enable");
      enableClient.close();
      assert.equal(await waitForHostAvailability(dataDir, true), true);
      assert.equal(child.exitCode, null);

      child.kill("SIGTERM");
      assert.equal(await waitForExit(child), 0);
    } finally {
      await cleanup(dataDir, child);
    }
  },
);
