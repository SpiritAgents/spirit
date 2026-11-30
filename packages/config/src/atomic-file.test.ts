import assert from "node:assert/strict";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";

import { serializeByPath, writeFileAtomic, writeJsonAtomic } from "./atomic-file.js";

async function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "spirit-atomic-file-"));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("writes text and bytes, creating missing parent directories", async () => {
  await withTempDir(async (dir) => {
    const textPath = join(dir, "nested", "deeper", "state.txt");
    await writeFileAtomic(textPath, "hello\n");
    assert.equal(await readFile(textPath, "utf8"), "hello\n");

    const bytesPath = join(dir, "nested", "state.bin");
    await writeFileAtomic(bytesPath, new Uint8Array([0, 1, 2, 255]));
    assert.deepEqual([...(await readFile(bytesPath))], [0, 1, 2, 255]);
  });
});

test("replaces existing content and leaves no temporary file", async () => {
  await withTempDir(async (dir) => {
    const path = join(dir, "state.json");
    await writeFile(path, "a much longer previous document\n");
    await writeFileAtomic(path, "next\n");
    assert.equal(await readFile(path, "utf8"), "next\n");
    assert.deepEqual(await readdir(dir), ["state.json"]);
  });
});

test("removes the temporary file and keeps the target when the replace fails", async () => {
  await withTempDir(async (dir) => {
    // A file cannot be renamed over a non-empty directory on any platform.
    const path = join(dir, "state.json");
    await mkdir(path);
    await writeFile(join(path, "child"), "kept");
    await assert.rejects(writeFileAtomic(path, "next\n"));
    assert.deepEqual(await readdir(dir), ["state.json"]);
    assert.equal(await readFile(join(path, "child"), "utf8"), "kept");
  });
});

test.skipIf(process.platform === "win32")("applies an explicit mode", async () => {
  await withTempDir(async (dir) => {
    const path = join(dir, "secret");
    await writeFileAtomic(path, "one\n", { mode: 0o600 });
    assert.equal((await stat(path)).mode & 0o777, 0o600);

    await chmod(path, 0o644);
    await writeFileAtomic(path, "two\n", { mode: 0o600 });
    assert.equal((await stat(path)).mode & 0o777, 0o600);
  });
});

test.skipIf(process.platform === "win32")(
  "keeps the mode of an existing file when none is given",
  async () => {
    await withTempDir(async (dir) => {
      const path = join(dir, "state.json");
      await writeFile(path, "one\n");
      for (const mode of [0o600, 0o664]) {
        await chmod(path, mode);
        await writeFileAtomic(path, "two\n");
        assert.equal((await stat(path)).mode & 0o777, mode);
      }
    });
  },
);

test.skipIf(process.platform === "win32")("writes through a symlink to its target", async () => {
  await withTempDir(async (dir) => {
    const real = join(dir, "real", "state.json");
    const link = join(dir, "state.json");
    await mkdir(join(dir, "real"));
    await writeFile(real, "one\n");
    await symlink(real, link);

    await writeFileAtomic(link, "two\n");

    assert.equal(await readlink(link), real);
    assert.equal(await readFile(real, "utf8"), "two\n");
    assert.deepEqual(await readdir(join(dir, "real")), ["state.json"]);
    assert.deepEqual((await readdir(dir)).sort(), ["real", "state.json"]);
  });
});

test("concurrent writers never leave a torn file", async () => {
  await withTempDir(async (dir) => {
    const path = join(dir, "state.json");
    const documents = Array.from({ length: 24 }, (_, writer) => ({
      writer,
      padding: String(writer % 10).repeat(64 * 1024 + writer * 997),
    }));
    const writers = { done: false };
    const observed: string[] = [];
    const reader = (async () => {
      while (!writers.done) {
        try {
          observed.push(await readFile(path, "utf8"));
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
      }
    })();

    await Promise.all(documents.map((document) => writeJsonAtomic(path, document)));
    writers.done = true;
    await reader;
    observed.push(await readFile(path, "utf8"));

    const complete = new Set(documents.map((document) => `${JSON.stringify(document, null, 2)}\n`));
    for (const text of observed) {
      assert.ok(complete.has(text), "observed a document no writer produced in full");
    }
    assert.deepEqual(await readdir(dir), ["state.json"]);
  });
});

test("serializes JSON with a trailing newline, pretty by default", async () => {
  await withTempDir(async (dir) => {
    const path = join(dir, "state.json");
    const value = { list: [1, 2], nested: { ok: true } };

    await writeJsonAtomic(path, value);
    assert.equal(await readFile(path, "utf8"), `${JSON.stringify(value, null, 2)}\n`);

    await writeJsonAtomic(path, value, { pretty: false });
    assert.equal(await readFile(path, "utf8"), `${JSON.stringify(value)}\n`);
  });
});

test("serializeByPath runs work for one file in call order and survives failures", async () => {
  const events: string[] = [];
  const step = (name: string, delayMs: number, fail = false) =>
    serializeByPath(join("relative", "..", "state.json"), async () => {
      events.push(`start ${name}`);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      events.push(`end ${name}`);
      if (fail) throw new Error(name);
      return name;
    });

  const first = step("a", 15);
  const second = step("b", 5, true);
  const third = serializeByPath("state.json", async () => {
    events.push("c");
    return "c";
  });

  assert.equal(await first, "a");
  await assert.rejects(second, /b/u);
  assert.equal(await third, "c");
  assert.deepEqual(events, ["start a", "end a", "start b", "end b", "c"]);
});

test("serializeByPath does not serialize different files", async () => {
  let active = 0;
  let maxActive = 0;
  const work = async () => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise((resolve) => setTimeout(resolve, 10));
    active -= 1;
  };
  await Promise.all([serializeByPath("one.json", work), serializeByPath("two.json", work)]);
  assert.equal(maxActive, 2);
});
