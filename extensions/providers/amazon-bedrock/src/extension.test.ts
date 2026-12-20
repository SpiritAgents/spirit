import assert from "node:assert/strict";
import { text as readBody } from "node:stream/consumers";
import { BedrockClient } from "@aws-sdk/client-bedrock";
import { afterEach, describe, it, vi } from "vitest";

import { ProviderContractError, type ProviderStreamEvent } from "@spiritagent/provider";

import { providerFixture } from "../../../../packages/provider/test/fixture.js";
import { createCachedIniCredentialProvider } from "./auth-cache.js";
import {
  applyBedrockPromptCacheMarkers,
  bedrockSupportsPromptCaching,
  buildBedrockModelMessages,
  buildBedrockTurnProviderOptions,
  classifyBedrockError,
} from "./bedrock-stream.js";
import { parseBedrockFoundationModelSummaries } from "./catalog.js";
import {
  activate,
  AMAZON_BEDROCK_PROVIDER_ID,
  isBedrockMantleOpenAiModel,
  readBedrockProviderConfig,
} from "./extension.js";
import { createBedrockMantleTokenResolver, generateBedrockSigV4BearerToken } from "./mantle.js";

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

describe("amazon-bedrock provider extension", () => {
  const { startServer, createTestContext } = providerFixture("amazon-bedrock", "");

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("streams Bedrock Converse with cachePoint and AI SDK v7 incremental tool-input previews", async () => {
    let seenBody: Record<string, unknown> | undefined;
    let seenAuthHeader: string | undefined;

    const { baseUrl } = await startServer(async (req, res) => {
      const raw = await readBody(req);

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

  it("lists Bedrock foundation models via IAM without forwarding runtime baseUrl as control-plane endpoint", async () => {
    let observedClientEndpoint: unknown = "unset";
    vi.spyOn(BedrockClient.prototype, "send").mockImplementation(async function (
      this: BedrockClient,
    ) {
      observedClientEndpoint = this.config.endpoint;
      return {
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
      } as never;
    });

    const instance = await activate().providers[AMAZON_BEDROCK_PROVIDER_ID].createInstance(
      createTestContext(
        {
          authMode: "iam",
          awsRegion: "us-east-1",
          baseUrl: "https://custom-bedrock-runtime.example.test",
        },
        {
          accessKeyId: "AKIAIOSFODNN7EXAMPLE",
          secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
        },
      ),
    );

    const models = await instance.catalog!.list(new AbortController().signal);
    assert.equal(observedClientEndpoint, undefined);
    assert.equal(models.length, 1);
    assert.equal(models[0]?.name, "amazon.nova-pro-v1:0");
    assert.ok(models[0]?.capabilities.includes("image"));
    assert.deepEqual(models[0]?.effort?.values, ["low", "medium", "high"]);
  });

  it("emits output_config.effort, adaptive/between_tools/fixed-budget thinking, reasoning signature replay, and mid-conversation system projection", async () => {
    const turnFor = (
      modelName: string,
      knobs: { effort?: "low" | "medium" | "high" | "xhigh" | "max"; thinking?: boolean },
    ) =>
      buildBedrockTurnProviderOptions({
        purpose: "agent",
        model: { name: modelName, profile: undefined },
        knobs,
        system: [],
        messages: [],
        tools: [],
        signal: new AbortController().signal,
      });

    // Adaptive-only Claude Opus 4.8 emits additionalModelRequestFields.output_config + adaptive thinking
    assert.deepEqual(
      turnFor("us.anthropic.claude-opus-4-8-v1:0", { effort: "high", thinking: true }),
      {
        bedrock: {
          additionalModelRequestFields: {
            thinking: { type: "adaptive", display: "summarized" },
            output_config: { effort: "high" },
          },
        },
      },
    );

    // Claude Opus 4.5 keeps fixed budget_tokens alongside output_config.effort
    assert.deepEqual(
      turnFor("us.anthropic.claude-opus-4-5-20251101-v1:0", { effort: "medium", thinking: true }),
      {
        bedrock: {
          reasoningConfig: { type: "enabled", budgetTokens: 12000 },
          additionalModelRequestFields: {
            output_config: { effort: "medium" },
          },
        },
      },
    );

    // Claude Sonnet 5.5 uses between_tools for thinking-off, unless effort is in offBlockedEfforts
    assert.deepEqual(
      turnFor("us.anthropic.claude-sonnet-5-5-v1:0", { effort: "medium", thinking: false }),
      {
        bedrock: {
          additionalModelRequestFields: {
            thinking: { type: "between_tools" },
            output_config: { effort: "medium" },
          },
        },
      },
    );
    assert.deepEqual(
      turnFor("us.anthropic.claude-sonnet-5-5-v1:0", { effort: "xhigh", thinking: false }),
      {
        bedrock: {
          additionalModelRequestFields: {
            thinking: { type: "adaptive" },
            output_config: { effort: "xhigh" },
          },
        },
      },
    );

    // Mid-conversation system projection & producer-scoped reasoning signature replay
    const built = await buildBedrockModelMessages({
      system: ["Leading system."],
      messages: [
        { role: "user", content: [{ type: "text", text: "Hello" }] },
        {
          role: "assistant",
          content: [{ type: "text", text: "Thinking done." }],
          providerState: {
            producer: { instanceId: "amazon-bedrock", model: "us.anthropic.claude-opus-4-8-v1:0" },
            data: {
              reasoningParts: [
                {
                  type: "reasoning",
                  text: "Step 1",
                  providerOptions: { bedrock: { signature: "sig-xyz" } },
                },
              ],
            },
          },
        },
        { role: "system", content: "Mid-conversation notice." },
      ],
      assets: createTestContext({}).assets,
      enablePromptCaching: false,
      producerScope: { instanceId: "amazon-bedrock", model: "us.anthropic.claude-opus-4-8-v1:0" },
    });

    assert.equal(built[0]?.role, "system");
    const assistantContent = (built[2] as { content: Array<Record<string, unknown>> }).content;
    assert.equal(assistantContent[0]?.type, "reasoning");
    assert.deepEqual(
      (assistantContent[0]?.providerOptions as { bedrock?: { signature?: string } })?.bedrock,
      { signature: "sig-xyz" },
    );
    assert.equal(built[3]?.role, "user");
    const projectedText = JSON.stringify(built[3]?.content);
    assert.match(projectedText, /\[HOST_CONTEXT_FROM_SYSTEM\]/u);
    assert.match(projectedText, /Mid-conversation notice\./u);
  });

  it("routes Bedrock Mantle openai.gpt-* models to /openai/v1 Responses with SigV4 Bearer auth", async () => {
    assert.equal(isBedrockMantleOpenAiModel("openai.gpt-5.5"), true);
    assert.equal(isBedrockMantleOpenAiModel("anthropic.claude-sonnet-4-5-20250929-v1:0"), false);

    const token = generateBedrockSigV4BearerToken({
      region: "us-east-2",
      accessKeyId: "AKIAIOSFODNN7EXAMPLE",
      secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      now: new Date("2026-04-01T12:00:00Z"),
    });
    assert.ok(token.startsWith("bedrock-api-key-"));
    const decoded = Buffer.from(token.slice("bedrock-api-key-".length), "base64").toString("utf8");
    assert.match(decoded, /^bedrock\.us-east-2\.amazonaws\.com\/\?Action=CallWithBearerToken/u);
    assert.match(decoded, /X-Amz-Signature=[0-9a-f]{64}&Version=1$/u);

    let seenUrl = "";
    let seenAuth = "";
    const { baseUrl } = await startServer(async (req, res) => {
      seenUrl = req.url ?? "";
      seenAuth = req.headers.authorization ?? "";
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(
        `event: response.created\ndata: ${JSON.stringify({
          type: "response.created",
          response: { id: "resp_mantle_1", created_at: 1700000000, model: "openai.gpt-5.5" },
        })}\n\n`,
      );
      res.write(
        `event: response.output_text.delta\ndata: ${JSON.stringify({
          type: "response.output_text.delta",
          item_id: "m1",
          output_index: 0,
          content_index: 0,
          delta: "Mantle OK.",
        })}\n\n`,
      );
      res.write(
        `event: response.completed\ndata: ${JSON.stringify({
          type: "response.completed",
          response: {
            id: "resp_mantle_1",
            status: "completed",
            usage: { input_tokens: 5, output_tokens: 2, total_tokens: 7 },
          },
        })}\n\n`,
      );
      res.end();
    });

    const instance = await activate().providers[AMAZON_BEDROCK_PROVIDER_ID].createInstance(
      createTestContext(
        { authMode: "iam", awsRegion: "us-east-2", baseUrl },
        {
          accessKeyId: "AKIAIOSFODNN7EXAMPLE",
          secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
        },
      ),
    );

    const events: ProviderStreamEvent[] = [];
    for await (const ev of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "openai.gpt-5.5", profile: undefined },
      knobs: { effort: "high" },
      system: [],
      messages: [{ role: "user", content: [{ type: "text", text: "Hi Mantle" }] }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      events.push(ev);
    }

    assert.equal(seenUrl, "/openai/v1/responses");
    assert.ok(seenAuth.startsWith("Bearer bedrock-api-key-"));
    const text = events
      .filter(
        (e): e is Extract<ProviderStreamEvent, { type: "text-delta" }> => e.type === "text-delta",
      )
      .map((e) => e.delta)
      .join("");
    assert.equal(text, "Mantle OK.");
  });

  it("enforces prompt-caching compatibility and context-overflow classification", () => {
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
  });

  it("defaults to IAM and normalizes named profile settings", () => {
    assert.deepEqual(readBedrockProviderConfig({}), {
      authMode: "iam",
      awsRegion: "us-east-1",
    });
    assert.deepEqual(
      readBedrockProviderConfig({
        authMode: "profile",
        awsRegion: "US-WEST-2",
        awsProfile: " dev ",
      }),
      {
        authMode: "profile",
        awsRegion: "us-west-2",
        awsProfile: "dev",
      },
    );
  });

  it("replays provider-tool parts in assistant history as a compact provider_tool_history note", async () => {
    const built = await buildBedrockModelMessages({
      messages: [
        { role: "user", content: [{ type: "text", text: "Question" }] },
        {
          role: "assistant",
          content: [
            {
              type: "provider-tool",
              id: "ws_1",
              name: "web_search",
              status: "done",
              output: { action: { type: "search", query: "bedrock docs" } },
            },
            { type: "text", text: "Summary." },
          ],
        },
      ],
      assets: createTestContext({}).assets,
      enablePromptCaching: false,
    });

    const assistant = built.find((msg) => msg.role === "assistant") as
      | { content: unknown }
      | undefined;
    assert.deepEqual(assistant?.content, [
      {
        type: "text",
        text: '<provider_tool_history>\n- web_search [done]: search "bedrock docs"\n</provider_tool_history>\n\nSummary.',
      },
    ]);
  });

  it("extracts Bedrock reasoning signature providerState and cache token usage via shared stream bridge", async () => {
    const { baseUrl } = await startServer(async (req, res) => {
      for await (const chunk of req) {
        void chunk;
      }
      if (req.url?.includes("/converse-stream") && req.method === "POST") {
        res.writeHead(200, { "content-type": "application/vnd.amazon.eventstream" });
        const frames = [
          encodeAwsEventStreamFrame("messageStart", { role: "assistant" }),
          encodeAwsEventStreamFrame("contentBlockDelta", {
            contentBlockIndex: 0,
            delta: { reasoningContent: { text: "Checking state." } },
          }),
          encodeAwsEventStreamFrame("contentBlockDelta", {
            contentBlockIndex: 0,
            delta: { reasoningContent: { signature: "sig-bedrock-1" } },
          }),
          encodeAwsEventStreamFrame("contentBlockStop", { contentBlockIndex: 0 }),
          encodeAwsEventStreamFrame("contentBlockDelta", {
            contentBlockIndex: 1,
            delta: { text: "Done." },
          }),
          encodeAwsEventStreamFrame("contentBlockStop", { contentBlockIndex: 1 }),
          encodeAwsEventStreamFrame("messageStop", { stopReason: "end_turn" }),
          encodeAwsEventStreamFrame("metadata", {
            usage: {
              inputTokens: 100,
              outputTokens: 25,
              totalTokens: 125,
              cacheReadInputTokens: 60,
              cacheWriteInputTokens: 20,
            },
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
        { bearerToken: "br-token-sig" },
      ),
    );

    const events: ProviderStreamEvent[] = [];
    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "anthropic.claude-sonnet-4-5-20250929-v1:0", profile: undefined },
      knobs: { effort: "low" },
      system: ["Be brief."],
      messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      events.push(event);
    }

    const finish = events.find((e) => e.type === "finish");
    assert.ok(finish && finish.type === "finish");
    assert.equal(finish.result.usage.cacheReadTokens, 60);
    assert.equal(finish.result.usage.cacheWriteTokens, 20);
    assert.equal(finish.result.usage.outputTokens, 25);
    assert.deepEqual(finish.result.providerState?.producer, {
      instanceId: "amazon-bedrock",
      model: "anthropic.claude-sonnet-4-5-20250929-v1:0",
    });
    const reasoningParts = finish.result.providerState?.data.reasoningParts as
      | Array<{
          type: string;
          text: string;
          providerOptions?: { bedrock?: { signature?: string } };
        }>
      | undefined;
    assert.equal(reasoningParts?.[0]?.text, "Checking state.");
    assert.equal(reasoningParts?.[0]?.providerOptions?.bedrock?.signature, "sig-bedrock-1");
  });

  it("classifies AWS capital-Message HTTP 400 stream errors as context-overflow with upstream message", async () => {
    const { baseUrl } = await startServer(async (req, res) => {
      for await (const chunk of req) {
        void chunk;
      }
      res.writeHead(400, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          Message: "Input is too long for requested model.",
        }),
      );
    });

    const instance = await activate().providers[AMAZON_BEDROCK_PROVIDER_ID].createInstance(
      createTestContext(
        { authMode: "bearer", awsRegion: "us-east-1", baseUrl },
        { bearerToken: "br-token-overflow" },
      ),
    );

    const events: ProviderStreamEvent[] = [];
    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "anthropic.claude-sonnet-4-5-20250929-v1:0", profile: undefined },
      knobs: {},
      system: [],
      messages: [{ role: "user", content: [{ type: "text", text: "Hello" }] }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      events.push(event);
    }

    const errorEvent = events.find((e) => e.type === "error");
    assert.ok(errorEvent && errorEvent.type === "error");
    assert.equal(errorEvent.error.kind, "context-overflow");
    assert.equal(errorEvent.error.retryable, false);
    assert.match(errorEvent.error.message, /Input is too long for requested model/u);
  });

  it("returns [] for valid empty Bedrock catalog responses and throws ProviderContractError on malformed responses", async () => {
    const instance = await activate().providers[AMAZON_BEDROCK_PROVIDER_ID].createInstance(
      createTestContext(
        { authMode: "iam", awsRegion: "us-east-1" },
        {
          accessKeyId: "AKIAIOSFODNN7EXAMPLE",
          secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
        },
      ),
    );

    const spy = vi.spyOn(BedrockClient.prototype, "send");

    spy.mockResolvedValueOnce({ modelSummaries: [] } as never);
    assert.deepEqual(await instance.catalog!.list(new AbortController().signal), []);

    spy.mockResolvedValueOnce({} as never);
    assert.deepEqual(await instance.catalog!.list(new AbortController().signal), []);

    spy.mockResolvedValueOnce({ $metadata: {} } as never);
    assert.deepEqual(await instance.catalog!.list(new AbortController().signal), []);

    for (const malformed of [
      null,
      "bad",
      [],
      { error: "bad" },
      { $metadata: {}, error: "bad" },
      { data: [] },
      { modelSummaries: "invalid" },
      { modelSummaries: null },
    ]) {
      spy.mockResolvedValueOnce(malformed as never);
      await assert.rejects(
        () => instance.catalog!.list(new AbortController().signal),
        (err: unknown) =>
          err instanceof ProviderContractError && err.kind === "server" && err.retryable === true,
      );
    }
  });

  it("caches Mantle tokens before keyring/INI reads, respects STS expiration, and clears cache on error or invalidation", async () => {
    let nowMs = 1_700_000_000_000;
    let iamReads = 0;
    let activeIamKey = "AKIAIOSFODNN7EXAMPLE";
    const iamCtx = createTestContext(
      { authMode: "iam", awsRegion: "us-east-1" },
      {
        accessKeyId: activeIamKey,
        secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      },
    );
    const origGet = iamCtx.credentials.get.bind(iamCtx.credentials);
    iamCtx.credentials.get = async (slot) => {
      iamReads += 1;
      if (slot === "accessKeyId") return activeIamKey;
      return origGet(slot);
    };

    const iamResolver = createBedrockMantleTokenResolver(iamCtx, {
      authMode: "iam",
      awsRegion: "us-east-1",
      now: () => nowMs,
    });

    const firstToken = await iamResolver();
    const secondToken = await iamResolver();
    const thirdToken = await iamResolver();
    assert.equal(firstToken, secondToken);
    assert.equal(secondToken, thirdToken);
    assert.equal(iamReads, 3);

    // After 5m revalidation TTL with unchanged credentials, re-reads once and reuses same token
    nowMs += 5 * 60 * 1000 + 1;
    assert.equal(await iamResolver(), firstToken);
    assert.equal(iamReads, 6);

    // After another 5m with rotated IAM key, picks up rotated key and mints a fresh token
    activeIamKey = "AKIAROTATEDKEYEXAMPLE";
    nowMs += 5 * 60 * 1000 + 1;
    const rotatedToken = await iamResolver();
    assert.notEqual(rotatedToken, firstToken);
    assert.equal(iamReads, 9);

    // Explicit invalidation forces an immediate keyring read + token mint
    nowMs += 1_000;
    iamResolver.invalidate();
    const afterInvalidate = await iamResolver();
    assert.notEqual(afterInvalidate, rotatedToken);
    assert.equal(iamReads, 12);

    // Profile mode caches INI credentials, deduplicates concurrent calls, respects STS expiration, and does not cache failures
    let iniLoads = 0;
    let failNext = true;
    const cachedIni = createCachedIniCredentialProvider("dev", {
      now: () => nowMs,
      loader: async () => {
        iniLoads += 1;
        if (failNext) {
          failNext = false;
          throw new Error("Transient SSO failure");
        }
        return {
          accessKeyId: `AKIA_LOAD_${iniLoads}`,
          secretAccessKey: "secret",
          sessionToken: "sess-tok",
          expiration: new Date(nowMs + 30 * 60 * 1000),
        };
      },
    });

    const profileResolver = createBedrockMantleTokenResolver(
      createTestContext({ authMode: "profile", awsRegion: "us-east-1", awsProfile: "dev" }),
      {
        authMode: "profile",
        awsRegion: "us-east-1",
        awsProfile: "dev",
        profileCredentialProvider: cachedIni.getCredentials,
        now: () => nowMs,
      },
    );

    await assert.rejects(() => profileResolver(), /Transient SSO failure/u);
    assert.equal(iniLoads, 1);

    // Concurrent calls share a single INI load + token mint
    const [p1, p2] = await Promise.all([profileResolver(), profileResolver()]);
    assert.equal(p1, p2);
    assert.equal(iniLoads, 2);

    // Within STS expiration margin (including [expiration - 10m, expiration - 5m) window) -> stays cached without re-mint loop
    nowMs += 22 * 60 * 1000;
    assert.equal(await profileResolver(), p1);
    assert.equal(iniLoads, 2);

    // Past STS expiration minus 5m margin -> refreshes INI credentials and mints new token in lockstep
    nowMs += 4 * 60 * 1000;
    const refreshed = await profileResolver();
    assert.notEqual(refreshed, p1);
    assert.equal(iniLoads, 3);

    // Static profile credentials (no STS expiration) revalidate after 5m TTL instead of staying stale for ~12h
    let staticIniLoads = 0;
    let activeStaticProfileKey = "AKIA_STATIC_1";
    const staticIni = createCachedIniCredentialProvider("static-dev", {
      now: () => nowMs,
      loader: async () => {
        staticIniLoads += 1;
        return {
          accessKeyId: activeStaticProfileKey,
          secretAccessKey: "static-secret",
        };
      },
    });
    const staticProfileResolver = createBedrockMantleTokenResolver(
      createTestContext({ authMode: "profile", awsRegion: "us-east-1", awsProfile: "static-dev" }),
      {
        authMode: "profile",
        awsRegion: "us-east-1",
        awsProfile: "static-dev",
        profileCredentialProvider: staticIni.getCredentials,
        now: () => nowMs,
      },
    );

    const staticTok1 = await staticProfileResolver();
    assert.equal(staticIniLoads, 1);

    // Within 5m static TTL -> cached without reloading profile
    nowMs += 4 * 60 * 1000;
    assert.equal(await staticProfileResolver(), staticTok1);
    assert.equal(staticIniLoads, 1);

    // Past 5m static TTL with unchanged key -> revalidates profile once and reuses token
    nowMs += 1 * 60 * 1000 + 1;
    assert.equal(await staticProfileResolver(), staticTok1);
    assert.equal(staticIniLoads, 2);

    // Past next 5m static TTL with rotated key -> picks up rotated static profile key and mints fresh token
    activeStaticProfileKey = "AKIA_STATIC_2";
    nowMs += 5 * 60 * 1000 + 1;
    const staticTok2 = await staticProfileResolver();
    assert.notEqual(staticTok2, staticTok1);
    assert.equal(staticIniLoads, 3);
  });
});
