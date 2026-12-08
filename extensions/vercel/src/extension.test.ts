import assert from "node:assert/strict";
import { test } from "vitest";
import type {
  SpiritDesktopActionContext,
  SpiritExtensionContext,
} from "@spiritagent/extension-toolkit/desktop-ui";

import { createVercelCredentialManager, VERCEL_CREDENTIAL_SLOT } from "./credentials.js";
import { createVercelExtension, type VercelAuthorizationState } from "./extension.js";
import { vercelUsernameFromIdToken } from "./oauth.js";

const NOW = 1_800_000_000_000;

const idToken = (claims: Record<string, unknown>) =>
  ["header", Buffer.from(JSON.stringify(claims)).toString("base64url"), "signature"].join(".");

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function fixture() {
  const secrets = new Map<string, string>();
  const controller = new AbortController();
  let resolveResult!: (value: unknown) => void;
  const result = new Promise<unknown>((resolve) => {
    resolveResult = resolve;
  });
  const states: VercelAuthorizationState[] = [];
  const context: SpiritExtensionContext = {
    extension: {
      id: "built-in/vercel",
      name: "Vercel",
      version: "1.0.0",
      directoryPath: "/extension",
      manifestPath: "/extension/.spirit/extension.json",
      main: "index.mjs",
    },
    signal: controller.signal,
    log() {},
    host: {
      ui: {
        async open(_id, params) {
          states.push(params as VercelAuthorizationState);
          return {
            requestId: "view",
            result,
            update(next: unknown) {
              states.push(next as VercelAuthorizationState);
            },
            close: resolveResult,
          };
        },
      },
      async openExternal() {
        assert.fail("tests inject openExternal");
      },
      webViews: {} as never,
      tabs: {
        async list() {
          return [];
        },
        async open() {
          return {} as never;
        },
        async focus() {},
        async close() {},
        async update() {},
        emit() {},
      },
      automationTriggers: { async update() {} },
    },
    secrets: {
      async get(key) {
        return secrets.get(key);
      },
      async has(key) {
        return secrets.has(key);
      },
      async set(key, value) {
        secrets.set(key, value);
      },
      async update(key, updater) {
        const next = await updater(secrets.get(key));
        if (next === undefined) secrets.delete(key);
        else secrets.set(key, next);
        return next;
      },
      async delete(key) {
        secrets.delete(key);
      },
    },
    settings: {
      async get() {
        return undefined;
      },
      async getAll() {
        return {};
      },
      async set() {},
      async setAll() {
        return {};
      },
    },
  };
  return {
    context,
    secrets,
    states,
    action: { ...context, actionId: "authorize" } satisfies SpiritDesktopActionContext,
  };
}

test("authorizes via Vercel OAuth endpoints, stores the ID token username, and never leaks secrets", async () => {
  const f = fixture();
  const tokenRequests: URLSearchParams[] = [];
  const callbackResponses: Promise<Response>[] = [];
  let authorizationUrl: URL | undefined;
  const validIdToken = idToken({
    iss: "https://vercel.com",
    aud: "https://spirit.dev/oauth/client-metadata.json",
    preferred_username: "fixture-account",
  });

  const extension = createVercelExtension(f.context, {
    now: () => NOW,
    openExternal: async (url) => {
      authorizationUrl = new URL(url);
      const redirect = authorizationUrl.searchParams.get("redirect_uri")!;
      const state = authorizationUrl.searchParams.get("state")!;
      callbackResponses.push(fetch(`${redirect}?state=${state}&code=private-code`));
    },
    fetch: async (input, init) => {
      assert.equal(String(input), "https://api.vercel.com/login/oauth/token");
      tokenRequests.push(init?.body as URLSearchParams);
      return json({
        access_token: "private-access-token",
        refresh_token: "private-refresh-token",
        id_token: validIdToken,
        expires_in: 3600,
      });
    },
  });

  assert.deepEqual(await extension.actions.authorize(f.action), { connected: true });
  assert.equal((await callbackResponses[0]).status, 200);
  assert.equal(
    authorizationUrl ? authorizationUrl.origin + authorizationUrl.pathname : undefined,
    "https://vercel.com/oauth/authorize",
  );
  assert.equal(
    authorizationUrl?.searchParams.get("client_id"),
    "https://spirit.dev/oauth/client-metadata.json",
  );
  assert.equal(authorizationUrl?.searchParams.get("scope"), "openid profile offline_access");
  assert.equal(authorizationUrl?.searchParams.get("resource"), "https://mcp.vercel.com/");
  assert.equal(authorizationUrl?.searchParams.get("code_challenge_method"), "S256");

  assert.deepEqual(JSON.parse(f.secrets.get(VERCEL_CREDENTIAL_SLOT)!), {
    accessToken: "private-access-token",
    refreshToken: "private-refresh-token",
    accessTokenExpiresAt: NOW + 3_600_000,
    username: "fixture-account",
  });
  const verifier = tokenRequests[0]?.get("code_verifier");
  assert.ok(verifier);
  assert.equal(tokenRequests[0]?.get("code"), "private-code");
  assert.equal(tokenRequests[0]?.get("resource"), "https://mcp.vercel.com/");
  const pageState = JSON.stringify(f.states);
  for (const secret of [
    verifier,
    "private-code",
    "private-access-token",
    "private-refresh-token",
    validIdToken,
  ]) {
    assert.ok(!pageState.includes(secret));
  }
});

test("the account label comes from an ID token issued by Vercel for this client", () => {
  const claims = {
    iss: "https://vercel.com",
    aud: "https://spirit.dev/oauth/client-metadata.json",
    preferred_username: "fixture-account",
  };
  assert.equal(vercelUsernameFromIdToken(idToken(claims)), "fixture-account");
  assert.equal(
    vercelUsernameFromIdToken(idToken({ ...claims, aud: [claims.aud, "other"] })),
    "fixture-account",
  );
  assert.equal(vercelUsernameFromIdToken(idToken({ ...claims, aud: "other-client" })), undefined);
  assert.equal(
    vercelUsernameFromIdToken(idToken({ ...claims, iss: "https://example.com" })),
    undefined,
  );
  assert.equal(
    vercelUsernameFromIdToken(idToken({ ...claims, preferred_username: " " })),
    undefined,
  );
  assert.equal(vercelUsernameFromIdToken("not-a-jwt"), undefined);
  assert.equal(vercelUsernameFromIdToken(undefined), undefined);
});

test("a missing or untrusted ID token only drops the account label", async () => {
  const f = fixture();
  const manager = createVercelCredentialManager({
    secrets: f.context.secrets,
    fetch: async () => assert.fail("no token request was expected"),
    now: () => NOW,
  });
  for (const id_token of [
    undefined,
    idToken({ iss: "https://vercel.com", aud: "other-client", preferred_username: "spoofed" }),
  ]) {
    await manager.store({
      access_token: "access",
      refresh_token: "refresh",
      id_token,
      expires_in: 3600,
    });
    assert.deepEqual(JSON.parse(f.secrets.get(VERCEL_CREDENTIAL_SLOT)!), {
      accessToken: "access",
      refreshToken: "refresh",
      accessTokenExpiresAt: NOW + 3_600_000,
    });
  }
});
