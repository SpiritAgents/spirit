import assert from "node:assert/strict";
import { generateKeyPairSync, sign as signBytes, type KeyObject } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "vitest";

import type {
  AuthorizationStep,
  ProviderAuthorizationContext,
  ProviderInstanceContext,
  ProviderStreamEvent,
} from "@spiritagent/provider";

import { activate, CHATGPT_PROVIDER_ID } from "./extension.js";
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
                context_window: 272000,
                input_modalities: ["text", "image"],
                supported_reasoning_levels: [{ effort: "low" }, { effort: "high" }],
                default_reasoning_level: "high",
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
    const models = await instance.catalog!.list(new AbortController().signal);
    assert.equal(issuedTokenCount, 2);
    assert.equal(models.length, 1);
    assert.equal(models[0]?.name, "gpt-5.4");
    assert.equal(models[0]?.applyPatch, true);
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
    for (const removed of [
      "max_output_tokens",
      "max_completion_tokens",
      "temperature",
      "top_p",
      "truncation",
      "service_tier",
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

    const capturedBodies: Array<Record<string, unknown>> = [];
    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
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
      assert.equal("service_tier" in body, false);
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
    assert.equal(capturedBodies[0]?.prompt_cache_key, "spirit:cache-1");
  });
});
