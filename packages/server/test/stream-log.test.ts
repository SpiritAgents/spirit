import { mkdtemp, readdir, readFile, rm, truncate, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it, onTestFinished } from "vitest";

import { StreamLog } from "../src/stream-log.js";

it("reserves room for concurrent writers and only evicts inactive logs", async () => {
  const directory = await mkdtemp(join(tmpdir(), "stream-log-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const inactive = join(directory, "stream-1600000000000-0.jsonl");
  await writeFile(inactive, "");
  await truncate(inactive, 4_000_000);
  const writers = Array.from({ length: 25 }, () => new StreamLog(directory));
  await Promise.all(
    writers.map(async (writer, index) => {
      writer.append(`${index}\n`);
      await writer.flush();
    }),
  );
  const files = await readdir(directory);
  expect(files).toHaveLength(25);
  expect(files).not.toContain("stream-1600000000000-0.jsonl");

  // A stale modification time alone cannot establish that a writer has exited.
  await utimes(join(directory, files[0]!), 0, 0);
  const overflow = new StreamLog(directory);
  overflow.append("overflow\n");
  await overflow.flush();
  expect((await readdir(directory)).sort()).toEqual(files.sort());
  await Promise.all(
    writers.map(async (writer) => {
      writer.append("continued\n");
      await writer.flush();
    }),
  );
  const contents = await Promise.all(files.map((file) => readFile(join(directory, file), "utf8")));
  expect(contents.sort()).toEqual(writers.map((_, i) => `${i}\ncontinued\n`).sort());

  // At capacity a writer can still replace its own full file.
  const writer = writers[0]!;
  const line = "{}".padEnd(63_999) + "\n";
  for (let i = 0; i < 62; i++) writer.append(line);
  await writer.flush();
  writer.append(line);
  await writer.flush();
  const rotated = await readdir(directory);
  expect(rotated).toHaveLength(25);
  const replacement = rotated.filter((name) => !files.includes(name));
  expect(replacement).toHaveLength(1);
  expect(await readFile(join(directory, replacement[0]!), "utf8")).toBe(line);
});
