/** Only protocol categories from this list can cross into diagnostics. */
const types = new Set([
  "response.created",
  "response.in_progress",
  "response.completed",
  "response.failed",
  "response.incomplete",
  "response.output_item.added",
  "response.output_item.done",
  "response.function_call_arguments.delta",
  "response.function_call_arguments.done",
  "response.output_text.delta",
  "response.reasoning_summary_text.delta",
  "message_start",
  "message_stop",
  "message_delta",
  "content_block_start",
  "content_block_delta",
  "content_block_stop",
  "error",
  "ping",
  "done",
  "comment",
  "data",
]);
const reasons = new Set([
  "max_output_tokens",
  "content_filter",
  "length",
  "stop",
  "end_turn",
  "tool_calls",
  "tool_use",
  "max_tokens",
]);

export class TransportStats {
  status = 0;
  bytes = 0;
  chunks = 0;
  lastByteAt = 0;
  lastFrameAt = 0;
  frames: Record<string, number> = {};
  terminal = "";
  rawReason = "";
  state = "waiting";
}

const maxDataBytes = 64 * 1024;

function frameReader(stats: TransportStats) {
  // Copy only a bounded prefix so a partial line cannot retain a large fetch chunk.
  // Allow a UTF-8 BOM, the field prefix, and one byte to detect overflow.
  const partial = new Uint8Array(3 + "data: ".length + maxDataBytes + 1);
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  let firstLine = true;
  let pending = 0;
  let afterCR = false;
  let event = "";
  let data = "";
  let dataBytes = 0;
  let hasData = false;

  const count = (kind: string) => {
    stats.frames[kind] = (stats.frames[kind] ?? 0) + 1;
    stats.lastFrameAt = Date.now();
  };
  const dispatch = () => {
    if (dataBytes > maxDataBytes) {
      // The event field can still identify a terminal frame without parsing its payload.
      count("truncated");
      if (!event) return;
    }
    const payload = data.trim();
    let kind = event || (payload === "[DONE]" ? "done" : "data");
    if (
      payload.startsWith("{") &&
      (!event || /completed|incomplete|failed|message_delta/.test(event))
    ) {
      try {
        const body = JSON.parse(payload);
        if (!event && typeof body?.type === "string") kind = body.type;
        const reason =
          body?.response?.incomplete_details?.reason ??
          body?.choices?.[0]?.finish_reason ??
          body?.delta?.stop_reason;
        if (typeof reason === "string") stats.rawReason = reasons.has(reason) ? reason : "other";
      } catch {
        /* The SDK owns payload validation. */
      }
    }
    if (!types.has(kind)) kind = "other";
    count(kind);
    if (
      [
        "done",
        "response.completed",
        "response.incomplete",
        "response.failed",
        "message_stop",
        "error",
      ].includes(kind)
    )
      stats.terminal = kind;
  };
  const endLine = (line: Uint8Array) => {
    const length = line.length;
    const start =
      firstLine && length >= 3 && line[0] === 0xef && line[1] === 0xbb && line[2] === 0xbf ? 3 : 0;
    firstLine = false;
    const value = length ? decoder.decode(start ? line.subarray(start) : line) : "";
    if (!value) {
      if (hasData) dispatch();
      event = data = "";
      dataBytes = 0;
      hasData = false;
    } else if (value.startsWith(":")) {
      count("comment");
    } else if (value === "event" || value.startsWith("event:")) {
      const name = value.slice(value.startsWith("event: ") ? 7 : 6);
      event = !name || types.has(name) ? name : "other";
    } else if (value === "data" || value.startsWith("data:")) {
      const offset = value === "data" ? 4 : value.startsWith("data: ") ? 6 : 5;
      dataBytes += length - start - offset + (hasData ? 1 : 0);
      if (dataBytes <= maxDataBytes) data += (hasData ? "\n" : "") + value.slice(offset);
      else data = "";
      hasData = true;
    }
  };
  const append = (bytes: Uint8Array, start: number, end: number) => {
    const limit = Math.min(end, start + partial.length - pending);
    partial.set(bytes.subarray(start, limit), pending);
    pending += limit - start;
  };
  return (bytes: Uint8Array) => {
    let start = 0;
    for (let end = 0; end < bytes.length; end++) {
      const byte = bytes[end];
      if (byte !== 13 && byte !== 10) continue;
      if (pending) {
        append(bytes, start, end);
        endLine(partial.subarray(0, pending));
        pending = 0;
      } else if (byte !== 10 || !afterCR || start !== end) {
        endLine(bytes.subarray(start, Math.min(end, start + partial.length)));
      }
      afterCR = byte === 13;
      start = end + 1;
    }
    if (start < bytes.length) {
      append(bytes, start, bytes.length);
      afterCR = false;
    }
  };
}

/** Observe only bytes pulled by the fetch consumer. A tee could read ahead or retain unbounded data. */
export function observeResponse(response: Response, stats: TransportStats): Response {
  stats.status = response.status;
  stats.state = "headers";
  if (!response.body || !/^text\/event-stream\b/i.test(response.headers.get("content-type") ?? ""))
    return response;
  const read = frameReader(stats);
  const reader = response.body.getReader();
  const body = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          stats.state = "reading";
          const chunk = await reader.read();
          if (String(stats.state) === "cancelled") return;
          if (chunk.done) {
            stats.state = "eof";
            controller.close();
            return;
          }
          stats.state = "awaiting-pull";
          stats.bytes += chunk.value.byteLength;
          stats.chunks++;
          stats.lastByteAt = Date.now();
          try {
            read(chunk.value);
          } catch {
            /* Observation is best effort. */
          }
          controller.enqueue(chunk.value);
        } catch (error) {
          stats.state = "read-error";
          controller.error(error);
        }
      },
      cancel(reason) {
        stats.state = "cancelled";
        return reader.cancel(reason);
      },
    },
    { highWaterMark: 0 },
  );
  const observed = new Response(body, response);
  for (const key of ["url", "redirected", "type"] as const)
    Object.defineProperty(observed, key, { value: response[key] });
  return observed;
}
