import assert from "node:assert/strict";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, it } from "vitest";

import type { ProviderInstanceContext, ProviderStreamEvent } from "@spiritagent/provider";

import {
  applyBedrockPromptCacheMarkers,
  bedrockSupportsPromptCaching,
  buildBedrockTurnProviderOptions,
  classifyBedrockError,
} from "./bedrock-stream.js";
import { parseBedrockFoundationModelSummaries } from "./catalog.js";
import { activate, AMAZON_BEDROCK_PROVIDER_ID } from "./extension.js";
import { migrateLegacyBedrockConfig } from "./migrate.js";

/** Standard IEEE 802.3 CRC32 used by AWS EventStream binary frames. */
function crc32(buf: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc ^= buf[i]!;
    for (let j = 0; j < 8; j += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Encodes a single AWS EventStream binary message (`:event-type`, `:content-type`, `:message-type`). */
function encodeAwsEventStreamFrame(eventType: string, payloadObj: Record<string, unknown>): Buffer {
  const encodeHeader = (name: string, value: string): Buffer => {
    const nameBuf = Buffer.from(name, "utf8");
    const valBuf = Buffer.from(value, "utf8");
    const out = Buffer.alloc(1 + nameBuf.length + 1 + 2 + valBuf.length);
    let o = 0;
    out.writeUInt8(nameBuf.length, o);
    o += 1;
    nameBuf.copy(out, o);
    o += nameBuf.length;
    out.writeUInt8(7, o); // string header type
    o += 1;
    out.writeUInt16BE(valBuf.length, o);
    o += 2;
    valBuf.copy(out, o);
    return out;
  };

  const headers = Buffer.concat([
    encodeHeader(":message-type", "event"),
    encodeHeader(":content-type", "application/json"),
    encodeHeader(":event-type", eventType),
  ]);
  const payload = Buffer.from(JSON.stringify(payloadObj), "utf8");
  const totalLength = 12 + headers.length + payload.length + 4;

  const prelude = Buffer.alloc(8);
  prelude.writeUInt32BE(totalLength, 0);
  prelude.writeUInt32BE(headers.length, 4);
  const preludeCrc = Buffer.alloc(4);
  preludeCrc.writeUInt32BE(crc32(prelude), 0);

  const withoutMessageCrc = Buffer.concat([prelude, preludeCrc, headers, payload]);
  const messageCrc = Buffer.alloc(4);
  messageCrc.writeUInt32BE(crc32(withoutMessageCrc), 0);
  return Buffer.concat([withoutMessageCrc, messageCrc]);
}

function createTestContext(
  config: ProviderInstanceContext["config"],
  secrets: Record<string, string> = {},
): ProviderInstanceContext {
  return {
    instanceId: "amazon-bedrock",
    config,
    credentials: {
      async get(slot) {
        return secrets[slot];
      },
      async update(slot, updater) {
        const next = await updater(secrets[slot]);
        if (next === undefined) {
          delete secrets[slot];
        } else {
          secrets[slot] = next;
        }
        return next;
      },
    },
    fetch: globalThis.fetch,
    assets: {
      async read() {
        throw new Error("Unexpected asset read");
      },
      async save() {
        throw new Error("Unexpected asset save");
      },
    },
    log: { debug() {}, info() {}, warn() {}, error() {} },
    signal: new AbortController().signal,
  };
}

describe("amazon-bedrock provider extension", () => {
  const servers: Array<ReturnType<typeof createServer>> = [];

  afterEach(async () => {
    for (const server of servers.splice(0)) {
      server.close();
      server.closeIdleConnections();
    }
  });

  async function startServer(handler: RequestListener): Promise<{ baseUrl: string }> {
    const server = createServer(handler);
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    return { baseUrl: `http://127.0.0.1:${port}` };
  }

  it("streams Bedrock Converse with cachePoint and AI SDK v7 incremental tool-input previews", async () => {
    let seenBody: Record<string, unknown> | undefined;
    let seenAuthHeader: string | undefined;

    const { baseUrl } = await startServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const raw = Buffer.concat(chunks).toString("utf8");

      if (req.url?.includes("/converse-stream") && req.method === "POST") {
        seenAuthHeader = req.headers.authorization;
        seenBody = JSON.parse(raw) as Record<string, unknown>;
        res.writeHead(200, { "content-type": "application/vnd.amazon.eventstream" });
        const frames = [
          encodeAwsEventStreamFrame("messageStart", { role: "assistant" }),
          encodeAwsEventStreamFrame("contentBlockStart", {
            contentBlockIndex: 0,
            start: { toolUse: { toolUseId: "tool_1", name: "read_file" } },
          }),
          encodeAwsEventStreamFrame("contentBlockDelta", {
            contentBlockIndex: 0,
            delta: { toolUse: { input: '{"path":' } },
          }),
          encodeAwsEventStreamFrame("contentBlockDelta", {
            contentBlockIndex: 0,
            delta: { toolUse: { input: '"README.md"}' } },
          }),
          encodeAwsEventStreamFrame("contentBlockStop", { contentBlockIndex: 0 }),
          encodeAwsEventStreamFrame("messageStop", { stopReason: "tool_use" }),
          encodeAwsEventStreamFrame("metadata", {
            usage: { inputTokens: 42, outputTokens: 12, totalTokens: 54 },
          }),
        ];
        res.end(Buffer.concat(frames));
        return;
      }

      res.writeHead(404);
      res.end();
    });

    const instance = await activate().providers[AMAZON_BEDROCK_PROVIDER_ID].createInstance(
      createTestContext(
        { authMode: "bearer", awsRegion: "us-east-1", baseUrl },
        { bearerToken: "br-token-123" },
      ),
    );

    const events: ProviderStreamEvent[] = [];
    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "anthropic.claude-sonnet-4-5-20250929-v1:0", profile: undefined },
      knobs: { effort: "low" },
      system: ["System instructions."],
      messages: [{ role: "user", content: [{ type: "text", text: "Read README" }] }],
      tools: [
        {
          name: "read_file",
          description: "Read a file",
          inputSchema: {
            type: "object",
            properties: { path: { type: "string" } },
            required: ["path"],
          },
        },
      ],
      signal: new AbortController().signal,
    })) {
      events.push(event);
    }

    assert.equal(seenAuthHeader, "Bearer br-token-123");
    // Verify Converse cachePoint was injected on system & user messages.
    const systemBlocks = seenBody?.system as Array<Record<string, unknown>> | undefined;
    assert.ok(systemBlocks?.some((block) => block.cachePoint !== undefined));

    const previews = events.filter(
      (e): e is Extract<ProviderStreamEvent, { type: "tool-call-preview" }> =>
        e.type === "tool-call-preview",
    );
    assert.ok(previews.length >= 2);
    assert.equal(previews.at(-1)?.argumentsJson, '{"path":"README.md"}');
    assert.equal(previews.at(-1)?.done, true);

    const finish = events.find((e) => e.type === "finish");
    assert.ok(finish && finish.type === "finish");
    assert.equal(finish.result.finishReason, "tool-calls");
    assert.deepEqual(finish.result.assistant.toolCalls?.[0]?.arguments, { path: "README.md" });
    assert.equal(finish.result.usage.inputTokens, 42);
  });

  it("lists Bedrock foundation models via IAM ListFoundationModels and enriches with model knowledge", async () => {
    const { baseUrl } = await startServer((req, res) => {
      if (req.url?.startsWith("/foundation-models") && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            modelSummaries: [
              {
                modelId: "amazon.nova-pro-v1:0",
                modelName: "Nova Pro",
                providerName: "Amazon",
                inputModalities: ["TEXT", "IMAGE"],
                outputModalities: ["TEXT"],
                modelLifecycle: { status: "ACTIVE" },
              },
              {
                modelId: "amazon.titan-legacy-v1",
                modelName: "Titan Legacy",
                outputModalities: ["TEXT"],
                modelLifecycle: { status: "LEGACY" },
              },
            ],
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const instance = await activate().providers[AMAZON_BEDROCK_PROVIDER_ID].createInstance(
      createTestContext(
        { authMode: "iam", awsRegion: "us-east-1", baseUrl },
        {
          accessKeyId: "AKIAIOSFODNN7EXAMPLE",
          secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
        },
      ),
    );

    const models = await instance.catalog!.list(new AbortController().signal);
    assert.equal(models.length, 1);
    assert.equal(models[0]?.name, "amazon.nova-pro-v1:0");
    assert.ok(models[0]?.capabilities.includes("image"));
    assert.deepEqual(models[0]?.effort?.values, ["low", "medium", "high"]);
  });

  it("enforces prompt-caching compatibility, context-overflow classification, and legacy migration", () => {
    assert.equal(bedrockSupportsPromptCaching("anthropic.claude-sonnet-4-5-20250929-v1:0"), true);
    assert.equal(bedrockSupportsPromptCaching("anthropic.claude-3-haiku-20240307-v1:0"), false);
    assert.equal(bedrockSupportsPromptCaching("amazon.nova-pro-v1:0"), true);
    assert.equal(bedrockSupportsPromptCaching("amazon.nova-reel-v1:0"), false);

    const marked = applyBedrockPromptCacheMarkers([
      { role: "system", content: "sys" },
      { role: "user", content: [{ type: "text", text: "u1" }] },
    ]);
    assert.deepEqual(
      (marked[0] as { providerOptions?: { bedrock?: { cachePoint?: unknown } } }).providerOptions
        ?.bedrock?.cachePoint,
      { type: "default" },
    );

    const novaOpts = buildBedrockTurnProviderOptions({
      purpose: "agent",
      model: { name: "amazon.nova-pro-v1:0", profile: undefined },
      knobs: { effort: "high" },
      system: [],
      messages: [],
      tools: [],
      signal: new AbortController().signal,
    });
    assert.deepEqual(novaOpts, {
      bedrock: { reasoningConfig: { type: "enabled", maxReasoningEffort: "high" } },
    });

    const overflow = classifyBedrockError(
      new Error("ValidationException: Input is too long for requested model."),
      false,
    );
    assert.equal(overflow.kind, "context-overflow");
    assert.equal(overflow.retryable, false);

    const parsed = parseBedrockFoundationModelSummaries([
      {
        modelArn: "arn:aws:bedrock:us-east-1::foundation-model/amazon.nova-lite-v1:0",
        modelId: "amazon.nova-lite-v1:0",
        modelName: "Nova Lite",
        inputModalities: ["TEXT"],
        outputModalities: ["TEXT"],
      },
    ]);
    assert.equal(parsed[0]?.name, "amazon.nova-lite-v1:0");

    const migrated = migrateLegacyBedrockConfig({
      id: "amazon-bedrock",
      apiBase: "https://bedrock.eu-west-1.amazonaws.com",
      options: { awsRegion: "eu-west-1" },
    });
    assert.deepEqual(migrated.config, { authMode: "iam", awsRegion: "eu-west-1" });
    assert.equal(migrated.credentialSlotRename?.apiKey, "bearerToken");
  });
});
