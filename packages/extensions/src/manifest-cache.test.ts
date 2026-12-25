import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { onTestFinished, test, vi } from "vitest";

import {
  installPreparedExtensionDirectory,
  invalidateExtensionManifestCache,
  listInstalledExtensions,
} from "./install.js";
import {
  createExtensionWorkspace,
  writePreparedExtension,
} from "./test-fixtures/prepared-extension.js";

const watcher = vi.hoisted(() => ({ failRegistration: false }));

// A watcher can stay open without reporting changes in nested directories.
vi.mock("node:fs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:fs")>()),
  watch: () => {
    const events = Object.assign(new EventEmitter(), { close() {} });
    if (watcher.failRegistration) {
      queueMicrotask(() => events.emit("error", new Error("Watch unavailable")));
    }
    return events;
  },
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, stat: vi.fn(actual.stat) };
});

async function installFixture() {
  const { spiritDataDir, preparedRoot } = await createExtensionWorkspace();
  const installed = await installPreparedExtensionDirectory(
    { spiritDataDir },
    { preparedDirectoryPath: await writePreparedExtension(preparedRoot, { name: "studio" }) },
  );
  const start = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(start);
  onTestFinished(() => {
    clock.mockRestore();
    watcher.failRegistration = false;
    invalidateExtensionManifestCache(join(spiritDataDir, "extensions"));
  });
  const list = (locale = "en-US") => listInstalledExtensions({ spiritDataDir, locale });
  return { installed, list, start, clock };
}

test("asynchronous watch failures still allow short-lived cache hits", async () => {
  const { list, start, clock } = await installFixture();
  watcher.failRegistration = true;
  const first = await list();
  assert.equal(await list(), first);
  clock.mockReturnValue(start + 2_000);
  assert.notEqual(await list(), first);
});

test("silent watchers share throttled dump checks and invalidate all locales on disk edits", async () => {
  const { installed, list, start, clock } = await installFixture();
  const dump = await readFile(installed.manifestPath, "utf8");
  const first = await list();
  vi.mocked(stat).mockClear();
  const dumpChecks = () =>
    vi.mocked(stat).mock.calls.filter(([file]) => file === installed.manifestPath).length;

  assert.equal(await list(), first);
  assert.equal(dumpChecks(), 0);
  clock.mockReturnValue(start + 1_000);
  const unchanged = await Promise.all([list(), list(), list()]);
  assert.ok(unchanged.every((result) => result === first));
  assert.equal(dumpChecks(), 1);

  clock.mockReturnValue(start + 1_500);
  const localized = await list("zh-Hans-CN");
  await writeFile(installed.manifestPath, "{ invalid json");
  clock.mockReturnValue(start + 2_000);
  const [changed, concurrent] = await Promise.all([list(), list()]);
  assert.equal(changed, concurrent);
  assert.ok(changed[0]?.loadError);
  const refreshed = await list("zh-Hans-CN");
  assert.notEqual(refreshed, localized);
  assert.ok(refreshed[0]?.loadError);

  await rm(installed.manifestPath);
  clock.mockReturnValue(start + 3_000);
  assert.deepEqual(await list(), []);
  await writeFile(installed.manifestPath, dump);
  clock.mockReturnValue(start + 4_000);
  assert.equal((await list())[0]?.enabled, true);
});
