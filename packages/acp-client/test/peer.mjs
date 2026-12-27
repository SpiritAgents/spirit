import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";

function reply(id, result, callback) {
  send({ id, result }, callback);
}
function send(message, callback) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n", callback);
}
function update(sessionId, update) {
  send({ method: "session/update", params: { sessionId, update } });
}
function config(model, level) {
  const select = (id, currentValue, values) => ({
    id,
    name: id,
    category: id,
    type: "select",
    currentValue,
    options: values.map((value) => ({ value, name: value })),
  });
  return [
    select("model", model, ["base", "chosen"]),
    select("thought_level", level, model === "chosen" ? ["medium", "high"] : ["medium"]),
  ];
}

let pending;
let cancelled = false;
let prepared;
let model = "base";
let level = "medium";
for await (const line of createInterface({ input: process.stdin })) {
  const { method, params, id, result } = JSON.parse(line);
  switch (method) {
    case "initialize":
      if (process.argv.includes("--notify")) send({ method: "_ready", params: {} });
      if (process.argv.includes("--hold-stdio") || process.argv.includes("--independent-stdio")) {
        const inherit = process.argv.includes("--hold-stdio");
        if (inherit) process.on("SIGTERM", () => {});
        const script =
          "process.on('SIGTERM', () => {}); process.send('ready'); setTimeout(() => {}, 8000)";
        const holder = spawn(process.execPath, ["-e", script], {
          stdio: ["ignore", inherit ? "inherit" : "ignore", "ignore", "ipc"],
        });
        await once(holder, "message");
        reply(id, { protocolVersion: 1, _meta: { holder: holder.pid } });
        break;
      }
      reply(id, {
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: true,
          promptCapabilities: { audio: true },
          mcpCapabilities: { http: true },
          sessionCapabilities: { resume: {}, close: {} },
        },
      });
      break;
    case "session/resume":
      if (params.sessionId === "unreadable" || params.sessionId === "recoverable") {
        send({ id, error: { code: -32603, message: "Read failed" } });
        break;
      }
      if (params.sessionId === "missing") {
        send({ id, error: { code: -32002, message: "Session not found: missing" } });
        break;
      }
      if (params.sessionId === "missing-file") {
        send({ id, error: { code: -32002, message: "Resource not found: file:///input" } });
        break;
      }
      if (params.sessionId === "busy") {
        send({ id, error: { code: -32001, message: "Session busy" } });
        break;
      }
      prepared = params;
      reply(id, { configOptions: config(model, level) });
      break;
    case "session/load":
      if (params.sessionId === "unreadable") {
        send({ id, error: { code: -32002, message: "Session not found" } });
        break;
      }
      prepared = params;
      update(params.sessionId, {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "replay" },
      });
      reply(id, { configOptions: config(model, level) });
      break;
    case "session/new":
      prepared = params;
      reply(id, { sessionId: "fresh", configOptions: config(model, level) });
      break;
    case "session/set_config_option":
      if (params.configId === "model") model = params.value;
      if (params.configId === "thought_level") level = params.value;
      reply(id, { configOptions: config(model, level) });
      break;
    case "session/prompt": {
      const { _meta: meta } = prepared;
      pending = { id, sessionId: params.sessionId };
      const { sessionId } = params;
      const text = (type, text) =>
        update(sessionId, { sessionUpdate: type, content: { type: "text", text } });
      text("agent_thought_chunk", "planning");
      text(
        "agent_message_chunk",
        JSON.stringify({
          pid: process.pid,
          meta,
          model,
          level,
          request: params.prompt,
          servers: prepared.mcpServers,
        }),
      );
      if (process.argv.includes("--rich")) {
        update(sessionId, { sessionUpdate: "session_info_update", title: "Draft" });
        update(sessionId, {
          sessionUpdate: "plan",
          entries: [{ content: "Review", status: "in_progress", priority: "high" }],
        });
        update(sessionId, {
          sessionUpdate: "agent_message_chunk",
          content: { type: "image", mimeType: "image/png", data: "AQID" },
        });
        update(sessionId, {
          sessionUpdate: "agent_message_chunk",
          content: { type: "resource_link", uri: "docs://guide", name: "Guide" },
        });
        update(sessionId, {
          sessionUpdate: "usage_update",
          used: 10,
          size: 100,
          _meta: { tokens: 8 },
        });
        reply(id, { stopReason: "end_turn" });
        break;
      }
      if (process.argv.includes("--interrupt-usage")) {
        update(sessionId, { sessionUpdate: "usage_update", used: 11, size: 100 });
        send({ id, error: { code: -32603, message: "Interrupted" } });
        break;
      }
      const toolCall = {
        toolCallId: "operation",
        title: "Open file",
        kind: "read",
        rawInput: { path: "target" },
      };
      update(sessionId, { sessionUpdate: "tool_call", ...toolCall, status: "pending" });
      send({
        id: "permission",
        method: "session/request_permission",
        params: {
          sessionId,
          toolCall,
          options: [
            { optionId: "permanent", name: "Always", kind: "allow_always" },
            { optionId: "approved", name: "Approve", kind: "allow_once" },
            { optionId: "denied", name: "Deny", kind: "reject_once" },
          ],
        },
      });
      break;
    }
    case "session/cancel":
      cancelled = true;
      break;
    case "session/close":
      if (process.argv.includes("--drop-close")) process.exit(0);
      if (process.argv.includes("--leave-stdout-open")) {
        spawn(process.execPath, ["-e", "setTimeout(() => {}, 2000)"], {
          stdio: ["ignore", "inherit", "ignore"],
        });
        reply(id, {}, () => process.exit(0));
        break;
      }
      reply(id, {});
      break;
    default: {
      if (id !== "permission") throw new Error("Unexpected response");
      if (process.argv.includes("--exit-mid-prompt")) {
        const holder = spawn(process.execPath, ["-e", "setTimeout(() => {}, 4000)"], {
          stdio: ["ignore", "inherit", "ignore"],
        });
        update(pending.sessionId, {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: String(holder.pid) },
        });
        process.exitCode = 1;
        process.stdin.destroy();
        holder.unref();
        break;
      }
      if (process.argv.includes("--drop-prompt")) process.exit(0);
      const { outcome } = result;
      if (outcome.outcome === "cancelled" && !cancelled) throw new Error("Missing cancel");
      update(pending.sessionId, {
        sessionUpdate: "tool_call_update",
        toolCallId: "operation",
        status: outcome.optionId === "approved" ? "completed" : "failed",
        rawOutput: outcome.optionId ?? outcome.outcome,
      });
      if (process.argv.includes("--usage"))
        update(pending.sessionId, { sessionUpdate: "usage_update", used: 2000, size: 4096 });
      reply(pending.id, { stopReason: cancelled ? "cancelled" : "end_turn" });
      break;
    }
  }
}
