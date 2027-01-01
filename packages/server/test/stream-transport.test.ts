import { expect, it, vi } from "vitest";
import { observeResponse, TransportStats } from "../src/stream-transport.js";

const headers = { "Content-Type": "text/event-stream; charset=utf-8" };

async function observe(text: string, chunkSize = 1024) {
  const bytes = new TextEncoder().encode(text);
  const response = new Response(
    new ReadableStream({
      start(controller) {
        for (let i = 0; i < bytes.length; i += chunkSize)
          controller.enqueue(bytes.subarray(i, i + chunkSize));
        controller.close();
      },
    }),
    { headers },
  );
  const stats = new TransportStats();
  const observed = observeResponse(response, stats);
  expect(Buffer.from(await observed.arrayBuffer()).equals(bytes)).toBe(true);
  expect(stats.bytes).toBe(bytes.byteLength);
  expect(stats.state).toBe("eof");
  expect(JSON.stringify(stats)).not.toContain("private");
  return stats;
}

it("recognizes a data-only terminal response with a large output before the reason", async () => {
  const payload = JSON.stringify({
    type: "response.incomplete",
    response: {
      output: [{ text: "private-output".repeat(450) }],
      incomplete_details: { reason: "max_output_tokens" },
    },
  });
  const stats = await observe(`data: ${payload}\n\n`);
  expect(stats.frames).toEqual({ "response.incomplete": 1 });
  expect(stats.terminal).toBe("response.incomplete");
  expect(stats.rawReason).toBe("max_output_tokens");
});

it("joins split data lines across CRLF chunks and counts comments independently", async () => {
  const stats = await observe(
    'data: {"type":"response.incomplete",\r\n' +
      ': private-comment\r\ndata\r\ndata: "response":{"output":"私",\r\n' +
      'data:"incomplete_details":{"reason":"content_filter"}}}\r\n\r\n',
    1,
  );
  expect(stats.frames).toEqual({ comment: 1, "response.incomplete": 1 });
  expect(stats.terminal).toBe("response.incomplete");
  expect(stats.rawReason).toBe("content_filter");
});

it("discards event-only blocks and dispatches even empty data fields", async () => {
  const stats = await observe(
    "event: response.completed\r: private-comment\r\rdata\r\revent: ping\rdata:\r\r",
    1,
  );
  expect(stats.frames).toEqual({ comment: 1, data: 1, ping: 1 });
  expect(stats.terminal).toBe("");
});

it("marks oversized payloads, preserves explicit event types and resumes at the next frame", async () => {
  const stats = await observe(
    `data: {"type":"response.completed","text":"${"private".repeat(12000)}"}\n\n` +
      "event: response.failed\n" +
      `data: ${"私".repeat(12000)}\n`.repeat(2) +
      '\ndata: {"type":"private-type","choices":[{"finish_reason":"private-reason"}]}\n\n',
  );
  expect(stats.frames).toEqual({ truncated: 2, "response.failed": 1, other: 1 });
  expect(stats.terminal).toBe("response.failed");
  expect(stats.rawReason).toBe("other");
});

it("applies the byte limit to whole and split lines with a BOM and mixed line endings", async () => {
  const limit = 64 * 1024;
  const text =
    `\uFEFFdata: ${"私".repeat((limit - 1) / 3)}x\r\n\r` +
    `event: ping\ndata: ${"x".repeat(limit + 1)}\r\r\n` +
    "data: [DONE]\n\n";
  for (const size of [text.length * 3, 8192, 257]) {
    const stats = await observe(text, size);
    expect(stats.frames).toEqual({ data: 1, truncated: 1, ping: 1, done: 1 });
    expect(stats.terminal).toBe("done");
  }
});

it("forwards cancellation while a partial frame is waiting for more bytes", async () => {
  const cancel = vi.fn();
  const response = new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("event: response.completed\ndata: private"));
      },
      cancel,
    }),
    { headers },
  );
  const stats = new TransportStats();
  const reader = observeResponse(response, stats).body!.getReader();
  await reader.read();
  const pending = reader.read();
  await reader.cancel("private-reason");
  expect((await pending).done).toBe(true);
  expect(cancel).toHaveBeenCalledWith("private-reason");
  expect(stats.state).toBe("cancelled");
  expect(stats.frames).toEqual({});
  expect(JSON.stringify(stats)).not.toContain("private");
});
