import { readFileSync } from "node:fs";
import {
  mkdtemp,
  readdir,
  readFile,
  rm,
  truncate,
  unlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it, onTestFinished } from "vitest";

import { StreamLog } from "../src/stream-log.js";

it("seals the pending records when a flush is requested", async () => {
  const directory = await mkdtemp(join(tmpdir(), "stream-log-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const writer = new StreamLog(directory);
  writer.append("start\n");
  await writer.flush();
  const file = join(directory, (await readdir(directory))[0]!);

  writer.append("sample\n");
  const first = writer.flush().then(() => readFileSync(file, "utf8"));
  writer.append("end\n");
  await writer.flush();
  expect(await first).toBe("start\nsample\n");
  expect(await readFile(file, "utf8")).toBe("start\nsample\nend\n");
});

it("applies queue, line and rotation limits to individual buffered samples", async () => {
  const directory = await mkdtemp(join(tmpdir(), "stream-log-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const writer = new StreamLog(directory);
  // Leave four bytes in the queue, then in the current file.
  const full = "{}".padEnd(63_999) + "\n";
  for (let i = 0; i < 62; i++) writer.append(full);
  writer.append("{}".padEnd(31_995) + "\n");
  writer.append("overflow\n");
  await writer.flush();

  writer.append("0  \n");
  writer.append("é".repeat(32_000) + "\n");
  writer.append("1\n");
  writer.append("2\n");
  writer.append("3\n");
  await writer.flush();
  const files = await readdir(directory);
  expect(files).toHaveLength(2);
  const closed = files.find((file) => file.endsWith("-closed.jsonl"))!;
  const active = files.find((file) => file !== closed)!;
  const previous = await readFile(join(directory, closed));
  expect(previous.length).toBe(4_000_000);
  expect(previous.subarray(-4).toString()).toBe("0  \n");
  expect(await readFile(join(directory, active), "utf8")).toBe("1\n2\n3\n");
});

it("continues a buffered sequence after the current file becomes unavailable", async () => {
  const directory = await mkdtemp(join(tmpdir(), "stream-log-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const writer = new StreamLog(directory);
  writer.append("start\n");
  await writer.flush();
  await unlink(join(directory, (await readdir(directory))[0]!));

  writer.append("lost\n");
  writer.append("recovered\n");
  writer.append("next\n");
  await writer.flush();
  const files = await readdir(directory);
  expect(files).toHaveLength(1);
  expect(await readFile(join(directory, files[0]!), "utf8")).toBe("recovered\nnext\n");
});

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
