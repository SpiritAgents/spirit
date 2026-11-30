import { expect, it } from "vitest";
import { PresentationJournal } from "../src/presentation-journal.js";

it("preserves public replies independently of model history compaction", () => {
  const journal = new PresentationJournal();
  journal.append({ kind: "user", text: "Run the task" });
  journal.append({ kind: "runtime", event: { kind: "assistant-chunk", text: "First reply" } });
  const cursor = journal.snapshot().sequence;
  journal.append({ kind: "runtime", event: { kind: "assistant-chunk", text: "Offline reply" } });
  journal.acknowledge(cursor);
  const restored = new PresentationJournal(journal.snapshot());
  expect(restored.snapshot()).toEqual({
    sequence: 3,
    entries: [
      { sequence: 3, kind: "runtime", event: { kind: "assistant-chunk", text: "Offline reply" } },
    ],
  });
  expect(() => restored.acknowledge(4)).toThrow("Invalid presentation sequence");
});

it("does not duplicate durable task output logs inside the presentation journal", () => {
  const journal = new PresentationJournal();
  journal.append({
    kind: "runtime",
    event: {
      kind: "tool-execution-output-chunk",
      toolCallId: "shell",
      toolName: "shell",
      request: {},
      chunk: "output",
    },
  });
  expect(journal.snapshot()).toEqual({ sequence: 1, entries: [] });
});

it("journals a bounded excerpt of a large tool output without changing the live event", () => {
  const journal = new PresentationJournal();
  const output = `HEAD\n${"line\n".repeat(1_000_000)}TAIL`;
  const event = {
    kind: "tool-execution-finished" as const,
    execution: { toolCallId: "call", toolName: "grep", request: {}, output, failed: false },
  };

  journal.append({ kind: "runtime", event });

  const [entry] = journal.snapshot().entries;
  if (entry?.kind !== "runtime" || entry.event.kind !== "tool-execution-finished") {
    throw new Error("Expected the journaled tool execution.");
  }
  const journaled = entry.event.execution.output;
  expect(Buffer.byteLength(journaled, "utf8")).toBeLessThanOrEqual(64 * 1024);
  expect(journaled.startsWith("HEAD\n")).toBe(true);
  expect(journaled.endsWith("TAIL")).toBe(true);
  expect(event.execution.output).toBe(output);
});
