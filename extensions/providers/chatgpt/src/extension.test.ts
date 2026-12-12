import assert from "node:assert/strict";
import { generateKeyPairSync, sign as signBytes, type KeyObject } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "vitest";

import {
  ProviderContractError,
  type AuthorizationStep,
  type ProviderAuthorizationContext,
  type ProviderInstanceContext,
  type ProviderStreamEvent,
} from "@spiritagent/provider";

import { activate, CHATGPT_PROVIDER_ID, parseChatGptCatalogPayload } from "./extension.js";
import {
  CHATGPT_PLAN_USAGE_SCOPE,
  runChatGptAuthorization,
  setChatGptOAuthEndpointsForTests,
} from "./oauth.js";
import { patchStatelessStreamingResponsesBody } from "./stateless-streaming-fetch.js";

function signRs256Jwt(
  payload: Record<string, unknown>,
  privateKey: KeyObject,
  kid: string,
): string {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT", kid })).toString(
    "base64url",
  );
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signingInput = `${header}.${body}`;
  const sig = signBytes("sha256", Buffer.from(signingInput, "utf8"), privateKey).toString(
    "base64url",
  );
  return `${signingInput}.${sig}`;
}

describe("chatgpt provider extension", () => {
  const servers: Array<ReturnType<typeof createServer>> = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    setChatGptOAuthEndpointsForTests(undefined);
    for (const server of servers.splice(0)) {
      server.close();
      server.closeIdleConnections();
    }
    for (const dir of tempDirs.splice(0)) {
      await rm(dir, { recursive: true, force: true });
    }
  });

  function createCredStore(initial: Record<string, string> = {}) {
    const store = { ...initial };
    return {
      store,
      accessor: {
        async get(slot: string) {
          return store[slot];
        },
        async update(
          slot: string,
          updater: (
            current: string | undefined,
          ) => string | undefined | Promise<string | undefined>,
        ) {
          const next = await updater(store[slot]);
          if (next === undefined) {
            delete store[slot];
          } else {
            store[slot] = next;
          }
          return next;
        },
      },
    };
  }

  it("rejects headless authorization cleanly when loopback is unavailable", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "spirit-chatgpt-nolb-"));
    tempDirs.push(dataDir);
    const { accessor } = createCredStore();

    const ctx: ProviderAuthorizationContext = {
      instanceId: "chatgpt",
      config: {},
      credentials: accessor,
      fetch: globalThis.fetch,
      log: { debug() {}, info() {}, warn() {}, error() {} },
      loopbackAvailable: false,
      dataDir,
      signal: new AbortController().signal,
    };

    const steps: AuthorizationStep[] = [];
    for await (const step of activate().providers[CHATGPT_PROVIDER_ID].authorize!(ctx)) {
      steps.push(step);
    }
    assert.equal(steps.length, 1);
    assert.equal(steps[0]?.type, "failed");
    if (steps[0]?.type === "failed") {
      assert.equal(steps[0].code, "loopback_unavailable");
    }
  });

  it("completes full PKCE + JWKS OAuth flow, streams Responses, refreshes on 401, and wipes on refresh_token_reused", async () => {
    const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const jwk = {
      ...(publicKey.export({ format: "jwk" }) as Record<string, unknown>),
      kid: "k1",
      use: "sig",
    };

    let lastNonce = "";
    let issuedTokenCount = 0;
    let failRefreshWithReused = false;
    let authOrigin = "";

    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = Buffer.concat(chunks).toString("utf8");

      if (req.url === "/.well-known/jwks.json") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ keys: [jwk] }));
        return;
      }

      if (req.url === "/oauth/token" && req.method === "POST") {
        const params = new URLSearchParams(body);
        const grantType = params.get("grant_type");
        if (grantType === "authorization_code") {
          issuedTokenCount += 1;
          const idToken = signRs256Jwt(
            {
              iss: authOrigin,
              aud: "issued-client-1",
              sub: "user-sub-1",
              email: "dev@example.com",
              nonce: lastNonce,
              exp: Math.floor(Date.now() / 1000) + 3600,
            },
            privateKey,
            "k1",
          );
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              access_token: "at-initial-1",
              refresh_token: "rt-1",
              id_token: idToken,
              expires_in: 3600,
              scope: `openid email offline_access ${CHATGPT_PLAN_USAGE_SCOPE}`,
            }),
          );
          return;
        }
        if (grantType === "refresh_token") {
          if (failRefreshWithReused) {
            res.writeHead(400, { "content-type": "application/json" });
            res.end(
              JSON.stringify({
                error: "refresh_token_reused",
                error_description: "Refresh token was already used.",
              }),
            );
            return;
          }
          issuedTokenCount += 1;
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              access_token: "at-refreshed-2",
              refresh_token: "rt-2",
              expires_in: 3600,
              scope: `openid email offline_access ${CHATGPT_PLAN_USAGE_SCOPE}`,
            }),
          );
          return;
        }
      }

      if (req.url === "/v1/models" && req.method === "GET") {
        if (req.headers.authorization === "Bearer at-initial-1") {
          res.writeHead(401, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: { message: "expired" } }));
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            models: [
              {
                slug: "gpt-5.4",
                display_name: "GPT-5.4",
                visibility: "list",
                supported_in_api: true,
                priority: 1,
                context_window: 272000,
                input_modalities: ["text", "image"],
                apply_patch_tool_type: "freeform",
                supported_reasoning_levels: [
                  { effort: "low" },
                  { effort: "high" },
                  { effort: "ultra" },
                ],
                default_reasoning_level: "high",
                service_tiers: [
                  { id: "priority", name: "Fast", description: "2x speed, increased usage" },
                ],
              },
              { slug: "hidden-beta", visibility: "hide" },
            ],
          }),
        );
        return;
      }

      if (req.url === "/v1/responses" && req.method === "POST") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          `event: response.output_text.delta\ndata: ${JSON.stringify({
            type: "response.output_text.delta",
            item_id: "m1",
            output_index: 0,
            content_index: 0,
            delta: "ChatGPT OAuth ok!",
          })}\n\n`,
        );
        res.write(
          `event: response.completed\ndata: ${JSON.stringify({
            type: "response.completed",
            response: {
              id: "resp_cgpt_1",
              status: "completed",
              usage: { input_tokens: 8, output_tokens: 4 },
            },
          })}\n\n`,
        );
        res.end();
        return;
      }

      res.writeHead(404);
      res.end();
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    authOrigin = `http://127.0.0.1:${port}`;
    setChatGptOAuthEndpointsForTests({
      issuer: authOrigin,
      authorizationUrl: `${authOrigin}/authorize`,
      tokenUrl: `${authOrigin}/oauth/token`,
      jwksUrl: `${authOrigin}/.well-known/jwks.json`,
      resource: `${authOrigin}/v1`,
    });

    const dataDir = await mkdtemp(join(tmpdir(), "spirit-chatgpt-oauth-"));
    tempDirs.push(dataDir);
    const credStore = createCredStore();
    const impl = activate().providers[CHATGPT_PROVIDER_ID];

    const authCtx: ProviderAuthorizationContext = {
      instanceId: "chatgpt",
      config: { webSearchEnabled: true },
      credentials: credStore.accessor,
      fetch: globalThis.fetch,
      log: { debug() {}, info() {}, warn() {}, error() {} },
      loopbackAvailable: true,
      dataDir,
      signal: new AbortController().signal,
    };

    const steps: AuthorizationStep[] = [];
    for await (const step of impl.authorize!(authCtx)) {
      steps.push(step);
      if (step.type === "open-url") {
        assert.equal(step.requiresLoopback, true);
        assert.equal(step.message, undefined);
        const parsed = new URL(step.url);
        lastNonce = parsed.searchParams.get("nonce") ?? "";
        const redirectUri = parsed.searchParams.get("redirect_uri")!;
        const state = parsed.searchParams.get("state")!;
        // Simulate browser callback hitting loopback server.
        const cbRes = await fetch(
          `${redirectUri}?code=auth-code-99&state=${encodeURIComponent(state)}&client_id=issued-client-1`,
        );
        assert.equal(cbRes.status, 200);
      }
    }

    const completed = steps.find((s) => s.type === "completed");
    assert.ok(completed && completed.type === "completed");
    assert.equal(completed.accountLabel, "dev@example.com");
    credStore.store.oauth = completed.credentials.oauth!;

    const instanceCtx: ProviderInstanceContext = {
      instanceId: "chatgpt",
      config: { webSearchEnabled: true },
      credentials: credStore.accessor,
      fetch: globalThis.fetch,
      assets: {
        async read() {
          throw new Error("Unexpected read");
        },
        async save() {
          throw new Error("Unexpected save");
        },
      },
      log: { debug() {}, info() {}, warn() {}, error() {} },
      signal: new AbortController().signal,
    };
    const instance = await impl.createInstance(instanceCtx);

    // First /models request gets 401 on at-initial-1, refreshes via credentials.update, and succeeds!
    assert.equal(instance.describeModel, undefined);
    const models = await instance.catalog!.list(new AbortController().signal);
    assert.equal(issuedTokenCount, 2);
    assert.equal(models.length, 1);
    assert.equal(models[0]?.name, "gpt-5.4");
    assert.equal(models[0]?.applyPatch, true);
    assert.deepEqual(models[0]?.effort, { values: ["low", "high"], default: "high" });
    assert.deepEqual(models[0]?.serviceTiers, [
      { id: "priority", displayName: "Fast", description: "2x speed, increased usage" },
    ]);
    assert.equal(models[0]?.modes, undefined);
    assert.ok(models[0]?.capabilities.includes("image"));
    assert.equal(JSON.parse(credStore.store.oauth!).accessToken, "at-refreshed-2");

    // Stream a Responses turn with refreshed token.
    const streamEvents: ProviderStreamEvent[] = [];
    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "gpt-5.4", profile: undefined },
      knobs: { effort: "high" },
      system: ["Be brief."],
      messages: [{ role: "user", content: [{ type: "text", text: "ping" }] }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      streamEvents.push(event);
    }
    const text = streamEvents
      .filter(
        (e): e is Extract<ProviderStreamEvent, { type: "text-delta" }> => e.type === "text-delta",
      )
      .map((e) => e.delta)
      .join("");
    assert.equal(text, "ChatGPT OAuth ok!");

    // Expire token and trigger terminal refresh_token_reused -> wipes stored oauth slot!
    const storedObj = JSON.parse(credStore.store.oauth!) as Record<string, unknown>;
    storedObj.accessTokenExpiresAt = Date.now() - 1000;
    credStore.store.oauth = JSON.stringify(storedObj);
    failRefreshWithReused = true;

    await assert.rejects(
      () => instance.catalog!.list(new AbortController().signal),
      /already used/i,
    );
    assert.equal(credStore.store.oauth, undefined);
  });

  it("emits neutral failure codes for timeout, cancellation, access denial, and missing plan scope", async () => {
    const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const jwk = {
      ...(publicKey.export({ format: "jwk" }) as Record<string, unknown>),
      kid: "k-scope",
      use: "sig",
    };

    let lastNonce = "";
    let authOrigin = "";

    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));

      if (req.url === "/.well-known/jwks.json") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ keys: [jwk] }));
        return;
      }

      if (req.url === "/oauth/token" && req.method === "POST") {
        const idToken = signRs256Jwt(
          {
            iss: authOrigin,
            aud: "issued-client-scope",
            sub: "user-sub-scope",
            email: "scope@example.com",
            nonce: lastNonce,
            exp: Math.floor(Date.now() / 1000) + 3600,
          },
          privateKey,
          "k-scope",
        );
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            access_token: "at-no-plan",
            refresh_token: "rt-no-plan",
            id_token: idToken,
            expires_in: 3600,
            scope: "openid email offline_access",
          }),
        );
        return;
      }

      res.writeHead(404);
      res.end();
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    authOrigin = `http://127.0.0.1:${port}`;
    setChatGptOAuthEndpointsForTests({
      issuer: authOrigin,
      authorizationUrl: `${authOrigin}/authorize`,
      tokenUrl: `${authOrigin}/oauth/token`,
      jwksUrl: `${authOrigin}/.well-known/jwks.json`,
      resource: `${authOrigin}/v1`,
    });

    const dataDir = await mkdtemp(join(tmpdir(), "spirit-chatgpt-errcodes-"));
    tempDirs.push(dataDir);
    const makeCtx = (signal: AbortSignal): ProviderAuthorizationContext => ({
      instanceId: "chatgpt",
      config: {},
      credentials: createCredStore().accessor,
      fetch: globalThis.fetch,
      log: { debug() {}, info() {}, warn() {}, error() {} },
      loopbackAvailable: true,
      dataDir,
      signal,
    });

    // 1. Missing plan usage scope normalizes chatpass_v2_scope_not_authorized -> scope_not_authorized.
    const scopeSteps: AuthorizationStep[] = [];
    for await (const step of runChatGptAuthorization(makeCtx(new AbortController().signal))) {
      scopeSteps.push(step);
      if (step.type === "open-url") {
        assert.equal(step.message, undefined);
        const parsed = new URL(step.url);
        lastNonce = parsed.searchParams.get("nonce") ?? "";
        const redirectUri = parsed.searchParams.get("redirect_uri")!;
        const state = parsed.searchParams.get("state")!;
        const cbRes = await fetch(
          `${redirectUri}?code=code-noscope&state=${encodeURIComponent(state)}&client_id=issued-client-scope`,
        );
        assert.equal(cbRes.status, 200);
      }
    }
    const scopeFailed = scopeSteps.at(-1);
    assert.equal(scopeFailed?.type, "failed");
    if (scopeFailed?.type === "failed") {
      assert.equal(scopeFailed.code, "scope_not_authorized");
    }

    // 2. Callback access_denied yields code: "access_denied".
    const deniedSteps: AuthorizationStep[] = [];
    for await (const step of runChatGptAuthorization(makeCtx(new AbortController().signal))) {
      deniedSteps.push(step);
      if (step.type === "open-url") {
        const parsed = new URL(step.url);
        const redirectUri = parsed.searchParams.get("redirect_uri")!;
        const state = parsed.searchParams.get("state")!;
        const cbRes = await fetch(
          `${redirectUri}?error=access_denied&state=${encodeURIComponent(state)}`,
        );
        assert.equal(cbRes.status, 400);
      }
    }
    const deniedFailed = deniedSteps.at(-1);
    assert.equal(deniedFailed?.type, "failed");
    if (deniedFailed?.type === "failed") {
      assert.equal(deniedFailed.code, "access_denied");
    }

    // 3. Timeout yields code: "timeout".
    const timeoutSteps: AuthorizationStep[] = [];
    for await (const step of runChatGptAuthorization(makeCtx(new AbortController().signal), {
      timeoutMs: 25,
    })) {
      timeoutSteps.push(step);
    }
    const timeoutFailed = timeoutSteps.at(-1);
    assert.equal(timeoutFailed?.type, "failed");
    if (timeoutFailed?.type === "failed") {
      assert.equal(timeoutFailed.code, "timeout");
    }

    // 4. Caller abort yields code: "cancelled".
    const abortController = new AbortController();
    const cancelSteps: AuthorizationStep[] = [];
    for await (const step of runChatGptAuthorization(makeCtx(abortController.signal))) {
      cancelSteps.push(step);
      if (step.type === "open-url") {
        abortController.abort();
      }
    }
    const cancelFailed = cancelSteps.at(-1);
    assert.equal(cancelFailed?.type, "failed");
    if (cancelFailed?.type === "failed") {
      assert.equal(cancelFailed.code, "cancelled");
    }
  });

  it("patches stateless-streaming Responses bodies and streams jsonSchema without max_output_tokens", async () => {
    const patched = patchStatelessStreamingResponsesBody({
      model: "gpt-5.4",
      store: true,
      stream: false,
      max_output_tokens: 4096,
      max_completion_tokens: 2048,
      temperature: 0.7,
      top_p: 0.9,
      truncation: "disabled",
      service_tier: "priority",
      metadata: { trace: "1" },
      safety_identifier: "sid",
      user: "u_1",
      prompt_cache_retention: "24h",
      previous_response_id: "resp_prev",
      prompt_cache_key: "spirit:session-1",
      input: [
        { type: "message", role: "system", content: "You are helpful." },
        { type: "message", role: "user", content: "Hello" },
      ],
    });

    assert.equal(patched.store, false);
    assert.equal(patched.stream, true);
    assert.equal(patched.prompt_cache_key, "spirit:session-1");
    assert.equal(patched.service_tier, "priority");
    for (const removed of [
      "max_output_tokens",
      "max_completion_tokens",
      "temperature",
      "top_p",
      "truncation",
      "metadata",
      "safety_identifier",
      "user",
      "prompt_cache_retention",
      "previous_response_id",
    ]) {
      assert.equal(removed in patched, false, `expected ${removed} to be stripped`);
    }
    assert.deepEqual(patched.input, [
      { type: "message", role: "developer", content: "You are helpful." },
      { type: "message", role: "user", content: "Hello" },
    ]);

    const injectedTier = patchStatelessStreamingResponsesBody(
      { model: "gpt-5.4-nano", input: [] },
      { serviceTier: "  custom_fast  " },
    );
    assert.equal(injectedTier.service_tier, "custom_fast");

    const blankTierPreserves = patchStatelessStreamingResponsesBody(
      { model: "gpt-5.4", service_tier: "priority", input: [] },
      { serviceTier: "   " },
    );
    assert.equal(blankTierPreserves.service_tier, "priority");

    const omittedTier = patchStatelessStreamingResponsesBody({ model: "gpt-5.4", input: [] });
    assert.equal("service_tier" in omittedTier, false);

    const capturedBodies: Array<Record<string, unknown>> = [];
    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      if (req.url !== "/v1/responses" || req.method !== "POST") {
        res.writeHead(404);
        res.end();
        return;
      }
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
      capturedBodies.push(body);

      res.writeHead(200, { "content-type": "text/event-stream" });
      const text = capturedBodies.length === 1 ? "Chat ok" : '{"title":"Fixed"}';
      res.write(
        `event: response.created\ndata: ${JSON.stringify({
          type: "response.created",
          response: {
            id: `resp_${capturedBodies.length}`,
            created_at: 1700000000,
            model: "gpt-5.4",
          },
        })}\n\n`,
      );
      res.write(
        `event: response.output_item.added\ndata: ${JSON.stringify({
          type: "response.output_item.added",
          output_index: 0,
          item: { id: "m1", type: "message", role: "assistant", content: [] },
        })}\n\n`,
      );
      res.write(
        `event: response.output_text.delta\ndata: ${JSON.stringify({
          type: "response.output_text.delta",
          item_id: "m1",
          output_index: 0,
          content_index: 0,
          delta: text,
        })}\n\n`,
      );
      res.write(
        `event: response.completed\ndata: ${JSON.stringify({
          type: "response.completed",
          response: {
            id: `resp_${capturedBodies.length}`,
            status: "completed",
            usage: { input_tokens: 10, output_tokens: 4, total_tokens: 14 },
          },
        })}\n\n`,
      );
      res.end();
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const origin = `http://127.0.0.1:${port}`;
    setChatGptOAuthEndpointsForTests({
      issuer: origin,
      authorizationUrl: `${origin}/authorize`,
      tokenUrl: `${origin}/oauth/token`,
      jwksUrl: `${origin}/.well-known/jwks.json`,
      resource: `${origin}/v1`,
    });

    const credStore = createCredStore({
      oauth: JSON.stringify({
        clientId: "issued-client-1",
        extAgentHostId: "host-1",
        subject: "user-sub-1",
        accessToken: "at-valid",
        refreshToken: "rt-valid",
        accessTokenExpiresAt: Date.now() + 3600_000,
        refreshTokenExpiresAt: Date.now() + 86_400_000,
      }),
    });
    const instance = await activate().providers[CHATGPT_PROVIDER_ID].createInstance({
      instanceId: "chatgpt",
      config: { webSearchEnabled: false },
      credentials: credStore.accessor,
      fetch: globalThis.fetch,
      assets: {
        async read() {
          throw new Error("Unexpected read");
        },
        async save() {
          throw new Error("Unexpected save");
        },
      },
      log: { debug() {}, info() {}, warn() {}, error() {} },
      signal: new AbortController().signal,
    });

    for await (const _ of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "gpt-5.4", profile: undefined },
      knobs: { effort: "high", serviceTier: "priority" },
      maxOutputTokens: 2048,
      promptCacheKey: "spirit:cache-1",
      system: ["System instructions."],
      messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      // drain
    }

    const schemaResult = await instance.jsonSchema!.generate({
      purpose: "agent",
      model: { name: "gpt-5.4", profile: undefined },
      system: ["Summarize."],
      messages: [{ role: "user", content: [{ type: "text", text: "Fix bug" }] }],
      schemaName: "title",
      schema: {
        type: "object",
        properties: { title: { type: "string" } },
        required: ["title"],
        additionalProperties: false,
      },
      maxOutputTokens: 512,
      signal: new AbortController().signal,
    });

    assert.deepEqual(schemaResult.value, { title: "Fixed" });

    // Both chat and jsonSchema must stream, set store=false, omit max_output_tokens, and use developer role
    for (const body of capturedBodies) {
      assert.equal(body.stream, true);
      assert.equal(body.store, false);
      assert.equal("max_output_tokens" in body, false);
      const inputItems = body.input as Array<{ role?: string }>;
      assert.equal(
        inputItems.some((item) => item.role === "system"),
        false,
      );
      assert.equal(
        inputItems.some((item) => item.role === "developer"),
        true,
      );
    }
    assert.equal(capturedBodies[0]?.service_tier, "priority");
    assert.equal("service_tier" in (capturedBodies[1] ?? {}), false);
    assert.equal(capturedBodies[0]?.prompt_cache_key, "spirit:cache-1");
  });

  it("parses dynamic ChatGPT catalog metadata without static knowledge enrichment", () => {
    const profiles = parseChatGptCatalogPayload({
      models: [
        {
          slug: "gpt-6-luna",
          display_name: "GPT-6-Luna",
          description: "Fast model.",
          visibility: "list",
          supported_in_api: true,
          priority: 8,
          context_window: 272000,
          context_length: 999999,
          max_output_tokens: 32000,
          output_limit: 16000,
          input_modalities: ["text"],
          apply_patch_tool_type: null,
          supported_reasoning_levels: [
            { effort: "low", description: "Light" },
            { effort: "medium", description: "Balanced" },
            { effort: "ultra", description: "Delegated" },
          ],
          default_reasoning_level: "ultra",
          service_tiers: [
            { id: "priority", name: "Fast", description: "1.5x speed" },
            { id: "ultrafast", name: "Ultrafast" },
          ],
        },
        {
          slug: "gpt-6.2-sol",
          display_name: "GPT-6.2-Sol",
          description: "Primary coding model.",
          visibility: "list",
          supported_in_api: true,
          priority: 1,
          context_window: 500000,
          input_modalities: ["text", "image"],
          apply_patch_tool_type: "freeform",
          supported_reasoning_levels: [
            { effort: "low" },
            { effort: "high" },
            { effort: "xhigh" },
            { effort: "max" },
            { effort: "ultra" },
          ],
          default_reasoning_level: "low",
          service_tiers: [
            { id: "priority", name: "Fast", description: "2x speed, increased usage" },
          ],
        },
        {
          slug: "gpt-not-in-api",
          visibility: "list",
          supported_in_api: false,
          priority: 2,
        },
        {
          slug: "gpt-hidden",
          visibility: "hide",
          supported_in_api: true,
          priority: 0,
        },
      ],
    });

    assert.deepEqual(
      profiles.map((p) => p.name),
      ["gpt-6.2-sol", "gpt-6-luna"],
    );

    const sol = profiles[0]!;
    assert.deepEqual(sol, {
      name: "gpt-6.2-sol",
      displayName: "GPT-6.2-Sol",
      description: "Primary coding model.",
      capabilities: ["languageModel", "image"],
      contextLength: 500000,
      effort: {
        values: ["low", "high", "xhigh", "max"],
        default: "low",
      },
      serviceTiers: [
        { id: "priority", displayName: "Fast", description: "2x speed, increased usage" },
      ],
      applyPatch: true,
    });

    const luna = profiles[1]!;
    assert.deepEqual(luna, {
      name: "gpt-6-luna",
      displayName: "GPT-6-Luna",
      description: "Fast model.",
      capabilities: ["languageModel"],
      contextLength: 272000,
      effort: {
        values: ["low", "medium"],
      },
      serviceTiers: [
        { id: "priority", displayName: "Fast", description: "1.5x speed" },
        { id: "ultrafast", displayName: "Ultrafast" },
      ],
    });
    assert.equal(luna.applyPatch, undefined);
    assert.equal(luna.outputLimit, undefined);
    assert.equal(luna.modes, undefined);

    const fallback = parseChatGptCatalogPayload({ data: [{ id: "gpt-6.2-sol" }] });
    assert.deepEqual(fallback, [{ name: "gpt-6.2-sol", capabilities: ["languageModel"] }]);
  });

  it("respects catalog runtime flags for web_search, reasoning summaries, and code-completion effort", async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];
    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      if (req.url === "/v1/models" && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            models: [
              {
                slug: "gpt-no-extras",
                visibility: "list",
                supported_in_api: true,
                supports_search_tool: false,
                supports_reasoning_summaries: false,
              },
            ],
          }),
        );
        return;
      }
      if (req.url === "/v1/responses" && req.method === "POST") {
        capturedBodies.push(
          JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>,
        );
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          `event: response.created\ndata: ${JSON.stringify({
            type: "response.created",
            response: { id: "resp_meta", created_at: 1700000000, model: "gpt-no-extras" },
          })}\n\n`,
        );
        res.write(
          `event: response.output_item.added\ndata: ${JSON.stringify({
            type: "response.output_item.added",
            output_index: 0,
            item: { id: "m1", type: "message", role: "assistant", content: [] },
          })}\n\n`,
        );
        res.write(
          `event: response.output_text.delta\ndata: ${JSON.stringify({
            type: "response.output_text.delta",
            item_id: "m1",
            output_index: 0,
            content_index: 0,
            delta: '{"code":"x"}',
          })}\n\n`,
        );
        res.write(
          `event: response.completed\ndata: ${JSON.stringify({
            type: "response.completed",
            response: {
              id: "resp_meta",
              status: "completed",
              usage: { input_tokens: 5, output_tokens: 2 },
            },
          })}\n\n`,
        );
        res.end();
        return;
      }
      res.writeHead(404);
      res.end();
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const origin = `http://127.0.0.1:${port}`;
    setChatGptOAuthEndpointsForTests({
      issuer: origin,
      authorizationUrl: `${origin}/authorize`,
      tokenUrl: `${origin}/oauth/token`,
      jwksUrl: `${origin}/.well-known/jwks.json`,
      resource: `${origin}/v1`,
    });

    const credStore = createCredStore({
      oauth: JSON.stringify({
        clientId: "issued-client-1",
        extAgentHostId: "host-1",
        subject: "user-sub-1",
        accessToken: "at-valid",
        refreshToken: "rt-valid",
        accessTokenExpiresAt: Date.now() + 3600_000,
        refreshTokenExpiresAt: Date.now() + 86_400_000,
      }),
    });
    const instance = await activate().providers[CHATGPT_PROVIDER_ID].createInstance({
      instanceId: "chatgpt",
      config: { webSearchEnabled: true },
      credentials: credStore.accessor,
      fetch: globalThis.fetch,
      assets: {
        async read() {
          throw new Error("Unexpected read");
        },
        async save() {
          throw new Error("Unexpected save");
        },
      },
      log: { debug() {}, info() {}, warn() {}, error() {} },
      signal: new AbortController().signal,
    });

    await instance.catalog!.list(new AbortController().signal);

    for await (const _ of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "gpt-no-extras", profile: undefined },
      knobs: { effort: "high" },
      system: ["Be brief."],
      messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      // drain
    }

    await instance.jsonSchema!.generate({
      purpose: "code-completion",
      model: { name: "gpt-no-extras", profile: undefined },
      messages: [{ role: "user", content: [{ type: "text", text: "const x =" }] }],
      schemaName: "completion",
      schema: {
        type: "object",
        properties: { code: { type: "string" } },
        required: ["code"],
        additionalProperties: false,
      },
      signal: new AbortController().signal,
    });

    const chatBody = capturedBodies[0] as { tools?: unknown[]; reasoning?: { summary?: unknown } };
    assert.equal(chatBody.tools, undefined);
    assert.equal(chatBody.reasoning?.summary, undefined);

    const completionBody = capturedBodies[1] as { reasoning?: { effort?: unknown } };
    assert.equal(completionBody.reasoning?.effort, undefined);
  });

  it("injects dynamic and nano service tiers at the fetch boundary and omits reasoning.summary on non-code-completion jsonSchema", async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];
    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      if (req.url !== "/v1/responses" || req.method !== "POST") {
        res.writeHead(404);
        res.end();
        return;
      }
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
      capturedBodies.push(body);

      const isJsonSchemaCall = body.text !== undefined;
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(
        `event: response.created\ndata: ${JSON.stringify({
          type: "response.created",
          response: {
            id: `resp_tier_${capturedBodies.length}`,
            created_at: 1700000000,
            model: String(body.model ?? "gpt-5.4"),
          },
        })}\n\n`,
      );
      res.write(
        `event: response.output_item.added\ndata: ${JSON.stringify({
          type: "response.output_item.added",
          output_index: 0,
          item: { id: "m1", type: "message", role: "assistant", content: [] },
        })}\n\n`,
      );
      res.write(
        `event: response.output_text.delta\ndata: ${JSON.stringify({
          type: "response.output_text.delta",
          item_id: "m1",
          output_index: 0,
          content_index: 0,
          delta: isJsonSchemaCall ? '{"ok":true}' : "ok",
        })}\n\n`,
      );
      res.write(
        `event: response.completed\ndata: ${JSON.stringify({
          type: "response.completed",
          response: {
            id: `resp_tier_${capturedBodies.length}`,
            status: "completed",
            usage: { input_tokens: 5, output_tokens: 2 },
          },
        })}\n\n`,
      );
      res.end();
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const origin = `http://127.0.0.1:${port}`;
    setChatGptOAuthEndpointsForTests({
      issuer: origin,
      authorizationUrl: `${origin}/authorize`,
      tokenUrl: `${origin}/oauth/token`,
      jwksUrl: `${origin}/.well-known/jwks.json`,
      resource: `${origin}/v1`,
    });

    const credStore = createCredStore({
      oauth: JSON.stringify({
        clientId: "issued-client-1",
        extAgentHostId: "host-1",
        subject: "user-sub-1",
        accessToken: "at-valid",
        refreshToken: "rt-valid",
        accessTokenExpiresAt: Date.now() + 3600_000,
        refreshTokenExpiresAt: Date.now() + 86_400_000,
      }),
    });
    const instance = await activate().providers[CHATGPT_PROVIDER_ID].createInstance({
      instanceId: "chatgpt",
      config: { webSearchEnabled: false },
      credentials: credStore.accessor,
      fetch: globalThis.fetch,
      assets: {
        async read() {
          throw new Error("Unexpected read");
        },
        async save() {
          throw new Error("Unexpected save");
        },
      },
      log: { debug() {}, info() {}, warn() {}, error() {} },
      signal: new AbortController().signal,
    });

    // 1. Dynamic non-enum serviceTier must not throw InvalidArgumentError in @ai-sdk/openai.
    for await (const _ of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "gpt-5.4", profile: undefined },
      knobs: { effort: "high", serviceTier: "custom_fast" },
      system: ["Be brief."],
      messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      // drain
    }

    // 2. gpt-5.4-nano + priority must not have service_tier stripped by @ai-sdk/openai.
    for await (const _ of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "gpt-5.4-nano", profile: undefined },
      knobs: { effort: "low", serviceTier: "priority" },
      system: ["Be brief."],
      messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      // drain
    }

    // 3. Non-code-completion jsonSchema with effort + custom serviceTier omits reasoning.summary.
    const schemaResult = await instance.jsonSchema!.generate({
      purpose: "agent",
      model: { name: "gpt-5.4", profile: undefined },
      knobs: { effort: "high", serviceTier: "custom_fast" },
      system: ["Return JSON."],
      messages: [{ role: "user", content: [{ type: "text", text: "Check" }] }],
      schemaName: "check",
      schema: {
        type: "object",
        properties: { ok: { type: "boolean" } },
        required: ["ok"],
        additionalProperties: false,
      },
      signal: new AbortController().signal,
    });
    assert.deepEqual(schemaResult.value, { ok: true });

    assert.equal(capturedBodies.length, 3);
    assert.equal(capturedBodies[0]?.service_tier, "custom_fast");
    assert.equal(capturedBodies[1]?.model, "gpt-5.4-nano");
    assert.equal(capturedBodies[1]?.service_tier, "priority");

    const jsonSchemaBody = capturedBodies[2] as {
      service_tier?: unknown;
      reasoning?: { effort?: unknown; summary?: unknown };
    };
    assert.equal(jsonSchemaBody.service_tier, "custom_fast");
    assert.equal(jsonSchemaBody.reasoning?.effort, "high");
    assert.equal(jsonSchemaBody.reasoning?.summary, undefined);
  });

  it("lazily primes runtime metadata on a fresh instance including hidden API-supported models", async () => {
    let modelsRequestCount = 0;
    const capturedBodies: Array<Record<string, unknown>> = [];
    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      if (req.url === "/v1/models" && req.method === "GET") {
        modelsRequestCount += 1;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            models: [
              {
                slug: "gpt-hidden-restricted",
                visibility: "hide",
                supported_in_api: true,
                supports_search_tool: false,
                supports_reasoning_summaries: false,
              },
              {
                slug: "gpt-listed-restricted",
                visibility: "list",
                supported_in_api: true,
                supports_search_tool: false,
                supports_reasoning_summaries: false,
              },
            ],
          }),
        );
        return;
      }
      if (req.url === "/v1/responses" && req.method === "POST") {
        const parsedBody = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<
          string,
          unknown
        >;
        capturedBodies.push(parsedBody);
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          `event: response.created\ndata: ${JSON.stringify({
            type: "response.created",
            response: {
              id: `resp_lazy_${capturedBodies.length}`,
              created_at: 1700000000,
              model: String(parsedBody.model ?? "gpt-hidden-restricted"),
            },
          })}\n\n`,
        );
        res.write(
          `event: response.output_item.added\ndata: ${JSON.stringify({
            type: "response.output_item.added",
            output_index: 0,
            item: { id: "m1", type: "message", role: "assistant", content: [] },
          })}\n\n`,
        );
        res.write(
          `event: response.output_text.delta\ndata: ${JSON.stringify({
            type: "response.output_text.delta",
            item_id: "m1",
            output_index: 0,
            content_index: 0,
            delta: "ok",
          })}\n\n`,
        );
        res.write(
          `event: response.completed\ndata: ${JSON.stringify({
            type: "response.completed",
            response: {
              id: `resp_lazy_${capturedBodies.length}`,
              status: "completed",
              usage: { input_tokens: 4, output_tokens: 1 },
            },
          })}\n\n`,
        );
        res.end();
        return;
      }
      res.writeHead(404);
      res.end();
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const origin = `http://127.0.0.1:${port}`;
    setChatGptOAuthEndpointsForTests({
      issuer: origin,
      authorizationUrl: `${origin}/authorize`,
      tokenUrl: `${origin}/oauth/token`,
      jwksUrl: `${origin}/.well-known/jwks.json`,
      resource: `${origin}/v1`,
    });

    const createFreshInstance = () => {
      const credStore = createCredStore({
        oauth: JSON.stringify({
          clientId: "issued-client-1",
          extAgentHostId: "host-1",
          subject: "user-sub-1",
          accessToken: "at-valid",
          refreshToken: "rt-valid",
          accessTokenExpiresAt: Date.now() + 3600_000,
          refreshTokenExpiresAt: Date.now() + 86_400_000,
        }),
      });
      return activate().providers[CHATGPT_PROVIDER_ID].createInstance({
        instanceId: "chatgpt",
        config: { webSearchEnabled: true },
        credentials: credStore.accessor,
        fetch: globalThis.fetch,
        assets: {
          async read() {
            throw new Error("Unexpected read");
          },
          async save() {
            throw new Error("Unexpected save");
          },
        },
        log: { debug() {}, info() {}, warn() {}, error() {} },
        signal: new AbortController().signal,
      });
    };

    // Fresh instance without prior catalog.list(): concurrent turns share one /models prime and
    // honor flags for both hidden (visibility: "hide", supported_in_api: true) and listed models.
    const instance = await createFreshInstance();
    const drainTurn = async (modelName: string) => {
      for await (const _ of instance.chat!.streamTurn({
        purpose: "agent",
        model: { name: modelName, profile: undefined },
        knobs: { effort: "high" },
        system: ["Be brief."],
        messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }],
        tools: [],
        signal: new AbortController().signal,
      })) {
        // drain
      }
    };

    await Promise.all([drainTurn("gpt-hidden-restricted"), drainTurn("gpt-listed-restricted")]);

    assert.equal(modelsRequestCount, 1);
    assert.equal(capturedBodies.length, 2);
    for (const body of capturedBodies) {
      const typed = body as { tools?: unknown[]; reasoning?: { summary?: unknown } };
      assert.equal(typed.tools, undefined);
      assert.equal(typed.reasoning?.summary, undefined);
    }

    // testConnection() also populates runtime metadata so a subsequent turn does not re-fetch /models.
    const secondInstance = await createFreshInstance();
    await secondInstance.testConnection!(new AbortController().signal);
    assert.equal(modelsRequestCount, 2);

    for await (const _ of secondInstance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "gpt-hidden-restricted", profile: undefined },
      knobs: { effort: "high" },
      system: ["Be brief."],
      messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      // drain
    }

    assert.equal(modelsRequestCount, 2);
    const thirdBody = capturedBodies[2] as { tools?: unknown[]; reasoning?: { summary?: unknown } };
    assert.equal(thirdBody.tools, undefined);
    assert.equal(thirdBody.reasoning?.summary, undefined);
  });

  it("retries lazy runtime-metadata priming after a transient /models failure once cooldown elapses", async () => {
    let modelsRequestCount = 0;
    let failModels = true;
    const capturedBodies: Array<Record<string, unknown>> = [];

    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      if (req.url === "/v1/models" && req.method === "GET") {
        modelsRequestCount += 1;
        if (failModels) {
          res.writeHead(503, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: { message: "transient outage" } }));
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            models: [
              {
                slug: "gpt-recovered",
                visibility: "list",
                supported_in_api: true,
                supports_search_tool: false,
                supports_reasoning_summaries: false,
              },
            ],
          }),
        );
        return;
      }
      if (req.url === "/v1/responses" && req.method === "POST") {
        capturedBodies.push(
          JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>,
        );
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          `event: response.created\ndata: ${JSON.stringify({
            type: "response.created",
            response: {
              id: `resp_r_${capturedBodies.length}`,
              created_at: 1700000000,
              model: "gpt-recovered",
            },
          })}\n\n`,
        );
        res.write(
          `event: response.output_item.added\ndata: ${JSON.stringify({
            type: "response.output_item.added",
            output_index: 0,
            item: { id: "m1", type: "message", role: "assistant", content: [] },
          })}\n\n`,
        );
        res.write(
          `event: response.output_text.delta\ndata: ${JSON.stringify({
            type: "response.output_text.delta",
            item_id: "m1",
            output_index: 0,
            content_index: 0,
            delta: "ok",
          })}\n\n`,
        );
        res.write(
          `event: response.completed\ndata: ${JSON.stringify({
            type: "response.completed",
            response: {
              id: `resp_r_${capturedBodies.length}`,
              status: "completed",
              usage: { input_tokens: 4, output_tokens: 1 },
            },
          })}\n\n`,
        );
        res.end();
        return;
      }
      res.writeHead(404);
      res.end();
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const origin = `http://127.0.0.1:${port}`;
    setChatGptOAuthEndpointsForTests({
      issuer: origin,
      authorizationUrl: `${origin}/authorize`,
      tokenUrl: `${origin}/oauth/token`,
      jwksUrl: `${origin}/.well-known/jwks.json`,
      resource: `${origin}/v1`,
    });

    let nowMs = Date.now();
    const originalNow = Date.now;
    Date.now = () => nowMs;
    try {
      const credStore = createCredStore({
        oauth: JSON.stringify({
          clientId: "issued-client-1",
          extAgentHostId: "host-1",
          subject: "user-sub-1",
          accessToken: "at-valid",
          refreshToken: "rt-valid",
          accessTokenExpiresAt: nowMs + 3600_000,
          refreshTokenExpiresAt: nowMs + 86_400_000,
        }),
      });
      const instance = await activate().providers[CHATGPT_PROVIDER_ID].createInstance({
        instanceId: "chatgpt",
        config: { webSearchEnabled: true },
        credentials: credStore.accessor,
        fetch: globalThis.fetch,
        assets: {
          async read() {
            throw new Error("Unexpected read");
          },
          async save() {
            throw new Error("Unexpected save");
          },
        },
        log: { debug() {}, info() {}, warn() {}, error() {} },
        signal: new AbortController().signal,
      });

      const runTurn = async () => {
        for await (const _ of instance.chat!.streamTurn({
          purpose: "agent",
          model: { name: "gpt-recovered", profile: undefined },
          knobs: { effort: "high" },
          system: ["Be brief."],
          messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }],
          tools: [],
          signal: new AbortController().signal,
        })) {
          // drain
        }
      };

      // First turn hits 503 on /v1/models (best-effort turn still completes).
      await runTurn();
      assert.equal(modelsRequestCount, 1);

      // Immediate second turn within cooldown does not hammer /v1/models.
      failModels = false;
      await runTurn();
      assert.equal(modelsRequestCount, 1);

      // Once cooldown elapses, the next turn retries /v1/models and applies recovered metadata.
      nowMs += 60_001;
      await runTurn();
      assert.equal(modelsRequestCount, 2);
      const recoveredBody = capturedBodies[2] as {
        tools?: unknown[];
        reasoning?: { summary?: unknown };
      };
      assert.equal(recoveredBody.tools, undefined);
      assert.equal(recoveredBody.reasoning?.summary, undefined);

      // Subsequent turns stay primed and do not re-fetch /v1/models.
      nowMs += 120_000;
      await runTurn();
      assert.equal(modelsRequestCount, 2);
    } finally {
      Date.now = originalNow;
    }
  });

  it("normalizes streaming jsonSchema usage details and enforces non-retryable ChatGPT error codes", async () => {
    let requestCount = 0;
    const server = createServer(async (req, res) => {
      for await (const chunk of req) {
        void chunk;
      }
      if (req.url === "/v1/models" && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ models: [] }));
        return;
      }
      if (req.url !== "/v1/responses" || req.method !== "POST") {
        res.writeHead(404);
        res.end();
        return;
      }
      requestCount += 1;
      if (requestCount >= 2) {
        res.writeHead(429, {
          "content-type": "application/json",
          "retry-after-ms": "1",
        });
        res.end(
          JSON.stringify({
            error: {
              code: "subscription_sharing_usage_limit_exceeded",
              message: "Plan usage limit exceeded.",
            },
          }),
        );
        return;
      }

      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(
        `event: response.created\ndata: ${JSON.stringify({
          type: "response.created",
          response: { id: "resp_js_usage", created_at: 1700000000, model: "gpt-5.4" },
        })}\n\n`,
      );
      res.write(
        `event: response.output_item.added\ndata: ${JSON.stringify({
          type: "response.output_item.added",
          output_index: 0,
          item: { id: "m1", type: "message", role: "assistant", content: [] },
        })}\n\n`,
      );
      res.write(
        `event: response.output_text.delta\ndata: ${JSON.stringify({
          type: "response.output_text.delta",
          item_id: "m1",
          output_index: 0,
          content_index: 0,
          delta: '{"summary":"ok"}',
        })}\n\n`,
      );
      res.write(
        `event: response.completed\ndata: ${JSON.stringify({
          type: "response.completed",
          response: {
            id: "resp_js_usage",
            status: "completed",
            usage: {
              input_tokens: 30,
              input_tokens_details: { cached_tokens: 18 },
              output_tokens: 12,
              output_tokens_details: { reasoning_tokens: 4 },
              total_tokens: 42,
            },
          },
        })}\n\n`,
      );
      res.end();
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const origin = `http://127.0.0.1:${port}`;
    setChatGptOAuthEndpointsForTests({
      issuer: origin,
      authorizationUrl: `${origin}/authorize`,
      tokenUrl: `${origin}/oauth/token`,
      jwksUrl: `${origin}/.well-known/jwks.json`,
      resource: `${origin}/v1`,
    });

    const credStore = createCredStore({
      oauth: JSON.stringify({
        clientId: "issued-client-1",
        extAgentHostId: "host-1",
        subject: "user-sub-1",
        accessToken: "at-valid",
        refreshToken: "rt-valid",
        accessTokenExpiresAt: Date.now() + 3600_000,
        refreshTokenExpiresAt: Date.now() + 86_400_000,
      }),
    });
    const instance = await activate().providers[CHATGPT_PROVIDER_ID].createInstance({
      instanceId: "chatgpt",
      config: { webSearchEnabled: false },
      credentials: credStore.accessor,
      fetch: globalThis.fetch,
      assets: {
        async read() {
          throw new Error("Unexpected read");
        },
        async save() {
          throw new Error("Unexpected save");
        },
      },
      log: { debug() {}, info() {}, warn() {}, error() {} },
      signal: new AbortController().signal,
    });

    const schemaRequest = {
      purpose: "agent" as const,
      model: { name: "gpt-5.4", profile: undefined },
      system: ["Return JSON."],
      messages: [{ role: "user" as const, content: [{ type: "text" as const, text: "Check" }] }],
      schemaName: "summary",
      schema: {
        type: "object",
        properties: { summary: { type: "string" } },
        required: ["summary"],
        additionalProperties: false,
      },
      signal: new AbortController().signal,
    };

    const result = await instance.jsonSchema!.generate(schemaRequest);
    assert.deepEqual(result.value, { summary: "ok" });
    assert.ok(result.usage);
    assert.equal(result.usage.inputTokens, 30);
    assert.equal(result.usage.outputTokens, 12);
    assert.equal(result.usage.cacheReadTokens, 18);
    assert.equal(result.usage.reasoningTokens, 4);

    const streamEvents: ProviderStreamEvent[] = [];
    for await (const event of instance.chat!.streamTurn({
      purpose: "agent",
      model: { name: "gpt-5.4", profile: undefined },
      knobs: { effort: "low" },
      system: ["Be brief."],
      messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      streamEvents.push(event);
    }
    const errEvent = streamEvents.find((event) => event.type === "error");
    assert.ok(errEvent && errEvent.type === "error");
    assert.equal(errEvent.error.kind, "rate-limit");
    assert.equal(errEvent.error.retryable, false);
    assert.equal(errEvent.error.detail?.code, "subscription_sharing_usage_limit_exceeded");
  });

  it("strips tool turns and non-text assistant parts during structured JSON generation", async () => {
    let capturedBody: Record<string, unknown> | undefined;
    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      capturedBody = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(
        `event: response.created\ndata: ${JSON.stringify({
          type: "response.created",
          response: { id: "resp_json_2", created_at: 1700000000, model: "gpt-5.4" },
        })}\n\n`,
      );
      res.write(
        `event: response.output_item.added\ndata: ${JSON.stringify({
          type: "response.output_item.added",
          output_index: 0,
          item: { id: "msg_json_2", type: "message", role: "assistant", content: [] },
        })}\n\n`,
      );
      res.write(
        `event: response.output_text.delta\ndata: ${JSON.stringify({
          type: "response.output_text.delta",
          item_id: "msg_json_2",
          output_index: 0,
          content_index: 0,
          delta: JSON.stringify({ ok: true }),
        })}\n\n`,
      );
      res.write(
        `event: response.completed\ndata: ${JSON.stringify({
          type: "response.completed",
          response: {
            id: "resp_json_2",
            status: "completed",
            usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
          },
        })}\n\n`,
      );
      res.end();
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const origin = `http://127.0.0.1:${port}`;
    setChatGptOAuthEndpointsForTests({
      issuer: origin,
      authorizationUrl: `${origin}/authorize`,
      tokenUrl: `${origin}/oauth/token`,
      jwksUrl: `${origin}/.well-known/jwks.json`,
      resource: `${origin}/v1`,
    });

    const credStore = createCredStore({
      oauth: JSON.stringify({
        clientId: "issued-client-1",
        extAgentHostId: "host-1",
        subject: "user-sub-1",
        accessToken: "at-valid",
        refreshToken: "rt-valid",
        accessTokenExpiresAt: Date.now() + 3600_000,
        refreshTokenExpiresAt: Date.now() + 86_400_000,
      }),
    });
    const instance = await activate().providers[CHATGPT_PROVIDER_ID].createInstance({
      instanceId: "chatgpt",
      config: { webSearchEnabled: false },
      credentials: credStore.accessor,
      fetch: globalThis.fetch,
      assets: {
        async read() {
          throw new Error("Unexpected read");
        },
        async save() {
          throw new Error("Unexpected save");
        },
      },
      log: { debug() {}, info() {}, warn() {}, error() {} },
      signal: new AbortController().signal,
    });

    const result = await instance.jsonSchema!.generate({
      purpose: "utility",
      model: { name: "gpt-5.4", profile: undefined },
      system: ["Summarize."],
      messages: [
        { role: "user", content: [{ type: "text", text: "Check status" }] },
        {
          role: "assistant",
          content: [
            { type: "reasoning", text: "Need to inspect" },
            { type: "text", text: "Checking now." },
            {
              type: "tool-call",
              toolCallId: "call_1",
              toolName: "read_file",
              arguments: { path: "a.ts" },
            },
          ],
          toolCalls: [{ id: "call_1", name: "read_file", arguments: { path: "a.ts" } }],
        },
        {
          role: "tool",
          content: [
            {
              type: "tool-result",
              toolCallId: "call_1",
              toolName: "read_file",
              output: "file contents",
            },
          ],
        },
        { role: "user", content: [{ type: "text", text: "Return JSON." }] },
      ],
      schemaName: "status",
      schema: {
        type: "object",
        properties: { ok: { type: "boolean" } },
        required: ["ok"],
        additionalProperties: false,
      },
      signal: new AbortController().signal,
    });

    assert.deepEqual(result.value, { ok: true });
    const inputItems = (capturedBody?.input as Array<Record<string, unknown>>) ?? [];
    assert.equal(
      inputItems.some(
        (item) =>
          item.type === "function_call" ||
          item.type === "function_call_output" ||
          item.type === "reasoning",
      ),
      false,
    );
    const assistantItem = inputItems.find((item) => item.role === "assistant");
    assert.ok(assistantItem);
  });

  it("returns [] for valid empty catalog payloads and throws ProviderContractError on malformed payloads", () => {
    assert.deepEqual(parseChatGptCatalogPayload({ models: [] }), []);
    assert.deepEqual(parseChatGptCatalogPayload({ data: [] }), []);
    for (const malformed of [
      null,
      "bad",
      42,
      [],
      {},
      { error: "bad" },
      { models: "invalid" },
      { data: "invalid" },
    ]) {
      assert.throws(
        () => parseChatGptCatalogPayload(malformed),
        (err: unknown) =>
          err instanceof ProviderContractError && err.kind === "server" && err.retryable === true,
      );
    }
  });
});
