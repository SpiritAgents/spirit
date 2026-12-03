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

import { activate, CHATGPT_PROVIDER_ID, parseChatGptCatalogPayload } from "./extension.js";
import { migrateLegacyChatGptConfig } from "./migrate.js";
import { CHATGPT_PLAN_USAGE_SCOPE, setChatGptOAuthEndpointsForTests } from "./oauth.js";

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

  it("parses fallback data[] catalogs and migrates legacy config", () => {
    const fallback = parseChatGptCatalogPayload({ data: [{ id: "gpt-5.4" }] });
    assert.equal(fallback[0]?.name, "gpt-5.4");
    assert.equal(fallback[0]?.applyPatch, true);

    const migrated = migrateLegacyChatGptConfig({
      id: "chatgpt",
      apiBase: "https://api.openai.com/v1",
      options: { auth: "chatgpt-oauth", applyPatch: true, statelessStreamingResponses: true },
    });
    assert.deepEqual(migrated, {
      config: { webSearchEnabled: true },
      credentialSlotRename: { oauth: "oauth" },
    });
  });
});
