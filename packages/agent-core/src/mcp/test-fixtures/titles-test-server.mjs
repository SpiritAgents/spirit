import { createInterface } from "node:readline";

function writeMessage(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

const inputSchema = { type: "object", properties: {}, additionalProperties: false };

function handle(message) {
  if (message.method === "initialize") {
    writeMessage({
      jsonrpc: "2.0",
      id: message.id,
      result: {
        protocolVersion: message.params?.protocolVersion ?? "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "titles-test-server", title: "Titled Server", version: "1.0.0" },
      },
    });
    return;
  }

  if (message.method === "notifications/initialized" || message.method === "ping") {
    if (message.id !== undefined) {
      writeMessage({ jsonrpc: "2.0", id: message.id, result: {} });
    }
    return;
  }

  if (message.method === "tools/list") {
    writeMessage({
      jsonrpc: "2.0",
      id: message.id,
      result: {
        tools: [
          {
            name: "create_note",
            title: "Create Note",
            description: "Create a note",
            inputSchema,
            annotations: { title: "Annotation Title" },
          },
          {
            name: "archive_note",
            description: "Archive a note",
            inputSchema,
            annotations: { title: "Archive Note" },
          },
          { name: "plain_tool", description: "No titles", inputSchema },
        ],
      },
    });
    return;
  }

  if (message.id !== undefined) {
    writeMessage({
      jsonrpc: "2.0",
      id: message.id,
      error: { code: -32601, message: `Method not found: ${message.method}` },
    });
  }
}

const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (line.trim()) {
    handle(JSON.parse(line));
  }
});
