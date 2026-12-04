import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, describe, it } from "vitest";

import type { ProviderInstanceContext, ProviderStreamEvent } from "@spiritagent/provider";

import { DEFAULT_META_BASE_URL, resolveMetaBaseUrl } from "./endpoints.js";
import { activate, META_PROVIDER_ID, parseMetaCatalogPayload } from "./extension.js";
import { uploadMetaResponsesAsset } from "./file-upload.js";

function createTestContext(
  config: ProviderInstanceContext["config"],
  secrets: Record<string, string> = { apiKey: "meta-test-key" },
  assetBytes: Record<string, { bytes: Uint8Array; mimeType: string; filename?: string }> = {},
  savedAssets: Array<{ bytes: Uint8Array; mimeType: string }> = [],
): ProviderInstanceContext {
  return {
    instanceId: "meta",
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
      async read(ref) {
        const found = assetBytes[ref.id];
        if (!found) {
          throw new Error(`Missing asset ${ref.id}`);
        }
        return found;
      },
      async save(bytes, mimeType) {
        savedAssets.push({ bytes, mimeType });
        return { id: `saved-${savedAssets.length}`, mimeType, byteLength: bytes.byteLength };
      },
    },
    log: { debug() {}, info() {}, warn() {}, error() {} },
    signal: new AbortController().signal,
  };
}

describe("meta provider extension", () => {
  const servers: Array<ReturnType<typeof createServer>> = [];

  afterEach(() => {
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
    return { baseUrl: `http://127.0.0.1:${port}/v1` };
  }

  it("enriches recognized Muse models and filters unrelated models from Meta catalog", () => {
    assert.equal(resolveMetaBaseUrl({}), DEFAULT_META_BASE_URL);

    const profiles = parseMetaCatalogPayload({
      data: [
        { id: "muse-wonder-1.0" },
        { id: "muse-spark-1.3-contributor" },
        { id: "muse-image-1.0" },
        { id: "sam-segmentation-v2" },
      ],
    });
    assert.equal(profiles.length, 3);
    const wonder = profiles.find((p) => p.name === "muse-wonder-1.0");
    assert.ok(wonder);
    assert.equal(wonder.displayName, "Muse Wonder 1.0");
    assert.equal(wonder.contextLength, 1_048_576);
    assert.ok(wonder.capabilities.includes("video"));

    const img = profiles.find((p) => p.name === "muse-image-1.0");
    assert.ok(img);
    assert.deepEqual(img.capabilities, ["imageGeneration"]);
  });

  it("uploads Responses files with purpose user_data and generates/edits Muse images via ctx.assets", async () => {
    let uploadedBody = "";
    let seenEditPath = "";
    let seenEditBody: Record<string, unknown> | undefined;
    const seenResponsesBodies: Array<Record<string, unknown>> = [];

    const { baseUrl } = await startServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = Buffer.concat(chunks).toString("utf8");

      if (req.url === "/v1/files" && req.method === "POST") {
        uploadedBody = body;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ id: "file_meta_77" }));
        return;
      }

      if (req.url === "/v1/responses" && req.method === "POST") {
        seenResponsesBodies.push(JSON.parse(body) as Record<string, unknown>);
        res.writeHead(200, { "content-type": "text/event-stream" });
        const events = [
          {
            type: "response.created",
            response: { id: "resp_meta_1", created_at: 1700000000, model: "muse-wonder-1.0" },
          },
          {
            type: "response.output_item.added",
            output_index: 0,
            item: { id: "msg_1", type: "message", role: "assistant", content: [] },
          },
          {
            type: "response.output_text.delta",
            item_id: "msg_1",
            output_index: 0,
            content_index: 0,
            delta: "Meta Responses ready.",
          },
          {
            type: "response.completed",
            response: {
              id: "resp_meta_1",
              status: "completed",
              usage: { input_tokens: 5, output_tokens: 3, total_tokens: 8 },
            },
          },
        ];
        for (const ev of events) {
          res.write(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
        }
        res.end();
        return;
      }

      if (req.url === "/v1/images/edits" && req.method === "POST") {
        seenEditPath = req.url;
        seenEditBody = JSON.parse(body) as Record<string, unknown>;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            output_format: "png",
            data: [{ b64_json: Buffer.from("MUSE_IMG").toString("base64") }],
          }),
        );
        return;
      }

      res.writeHead(404);
      res.end();
    });

    const savedAssets: Array<{ bytes: Uint8Array; mimeType: string }> = [];
    const ctx = createTestContext(
      { baseUrl, webSearchEnabled: true },
      { apiKey: "meta-live-key" },
      {
        "doc-1": {
          bytes: new Uint8Array([37, 80, 68, 70]),
          mimeType: "application/pdf",
          filename: "spec.pdf",
        },
        "vid-1": {
          bytes: new Uint8Array([0, 0, 0, 24]),
          mimeType: "video/mp4",
          filename: "clip.mp4",
        },
        "ref-img": {
          bytes: new Uint8Array([137, 80, 78, 71]),
          mimeType: "image/png",
          filename: "ref.png",
        },
      },
      savedAssets,
    );

    const fileId = await uploadMetaResponsesAsset(
      { id: "doc-1", mimeType: "application/pdf" },
      {
        baseUrl,
        apiKey: "meta-live-key",
        fetch: ctx.fetch,
        assets: ctx.assets,
        signal: new AbortController().signal,
      },
    );
    assert.equal(fileId, "file_meta_77");
    assert.match(uploadedBody, /name="purpose"\r\n\r\nuser_data/);

    const instance = await activate().providers[META_PROVIDER_ID].createInstance(ctx);
    const out = await instance.imageGeneration!.generate({
      model: "muse-image-1.0",
      prompt: "Add warm sunlight",
      size: "1024x1024",
      referenceImages: [{ id: "ref-img", mimeType: "image/png" }],
      signal: new AbortController().signal,
    });
    assert.equal(seenEditPath, "/v1/images/edits");
    assert.equal("moderation" in (seenEditBody ?? {}), false);
    assert.equal(Array.isArray(seenEditBody?.images), true);
    assert.equal(out.images.length, 1);
    assert.equal(savedAssets.length, 1);
    assert.equal(savedAssets[0]?.mimeType, "image/png");

    const events: ProviderStreamEvent[] = [];
    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "muse-wonder-1.0", profile: undefined },
      knobs: { effort: "high" },
      system: ["Be helpful."],
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "Analyze video" },
            { type: "video", asset: { id: "vid-1", mimeType: "video/mp4" }, mimeType: "video/mp4" },
          ],
        },
      ],
      tools: [],
      signal: new AbortController().signal,
    })) {
      events.push(event);
    }
    assert.equal(
      events.some((e) => e.type === "error"),
      false,
      `Unexpected stream error: ${JSON.stringify(events)}`,
    );
    const text = events
      .filter(
        (e): e is Extract<ProviderStreamEvent, { type: "text-delta" }> => e.type === "text-delta",
      )
      .map((e) => e.delta)
      .join("");
    assert.equal(text, "Meta Responses ready.");
    assert.deepEqual(seenResponsesBodies[0]?.reasoning, { effort: "high", summary: "auto" });
    assert.ok(
      Array.isArray(seenResponsesBodies[0]?.include) &&
        seenResponsesBodies[0].include.includes("reasoning.encrypted_content"),
    );
    const inputItems = seenResponsesBodies[0]?.input as Array<{
      content?: Array<{ type?: string; file_id?: string }>;
    }>;
    const inputFile = inputItems
      .flatMap((item) => (Array.isArray(item.content) ? item.content : []))
      .find((part) => part.type === "input_file");
    assert.deepEqual(inputFile, { type: "input_file", file_id: "file_meta_77" });
  });

  it("ships a valid manifest and complete locales without removed fields", () => {
    const rootDir = join(import.meta.dirname, "..");
    const manifest = JSON.parse(readFileSync(join(rootDir, "spirit-extension.json"), "utf8")) as {
      manifest: {
        contributes: {
          providers: Array<{
            configSchema: { properties: Record<string, unknown> };
            connectForm: { fields: Array<{ key: string }> };
          }>;
        };
      };
    };
    const provider = manifest.manifest.contributes.providers[0]!;
    assert.equal("protocol" in provider.configSchema.properties, false);
    assert.deepEqual(
      provider.connectForm.fields.map((f) => f.key),
      ["apiKey"],
    );

    const localesDir = join(rootDir, "locales");
    const localeFiles = readdirSync(localesDir).filter((f) => f.endsWith(".json"));
    assert.equal(localeFiles.length, 10);
    for (const file of localeFiles) {
      const locale = JSON.parse(readFileSync(join(localesDir, file), "utf8")) as {
        provider: { fields: Record<string, unknown> };
      };
      assert.deepEqual(Object.keys(locale.provider.fields), ["apiKey"]);
    }
  });
});
