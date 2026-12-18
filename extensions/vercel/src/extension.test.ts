import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "vitest";
import type {
  SpiritDesktopActionContext,
  SpiritDesktopViewSession,
  SpiritExtensionContext,
} from "@spiritagent/extension-sdk";
import {
  createOAuthMcpCredentialManager,
  OAUTH_MCP_MAX_REFRESH_WINDOW_MS,
  type OAuthAuthorizationState,
} from "@spiritagent/oauth";

import { createVercelExtension } from "./extension.js";
import {
  VERCEL_CREDENTIAL_SLOT,
  VERCEL_MCP_RESOURCE,
  VERCEL_OAUTH_AUTHORIZATION_URL,
  VERCEL_OAUTH_CLIENT_ID,
  VERCEL_OAUTH_CONFIG,
  VERCEL_OAUTH_ISSUER,
  VERCEL_OAUTH_REVOCATION_URL,
  VERCEL_OAUTH_SCOPE,
  VERCEL_OAUTH_TOKEN_URL,
} from "./oauth-config.js";

const NOW = 1_800_000_000_000;
const encodedIssuer = encodeURIComponent(VERCEL_OAUTH_ISSUER);

const idToken = (claims: Record<string, unknown>) =>
  ["header", Buffer.from(JSON.stringify(claims)).toString("base64url"), "signature"].join(".");

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function fixture() {
  const secrets = new Map<string, string>();
  const controller = new AbortController();
  const opened = deferred<SpiritDesktopViewSession>();
  const result = deferred<unknown>();
  const states: OAuthAuthorizationState[] = [];
  const context: SpiritExtensionContext = {
    extension: {
      id: "built-in/vercel",
      name: "Vercel",
      version: "1.0.0",
      directoryPath: "/extension",
      manifestPath: "/extension/.spirit/extension.json",
      main: "index.mjs",
    },
    product: { name: "Spirit" },
    locale: "en-US",
    contributionPoints: {
      list: () => [],
      onDidChange: () => () => {},
      getDefinition: () => undefined,
      listDefinitions: () => [],
      resolveIcon: async () => undefined,
    },
    apis: {} as SpiritExtensionContext["apis"],
    signal: controller.signal,
    log() {},
    host: {
      ui: {
        async open(_id, params) {
          states.push(params as OAuthAuthorizationState);
          const view = {
            requestId: "view",
            result: result.promise,
            update(next: unknown) {
              states.push(next as OAuthAuthorizationState);
            },
            close: result.resolve,
          };
          opened.resolve(view);
          return view;
        },
      },
      async openExternal() {
        assert.fail("tests inject openExternal");
      },
      webViews: {} as never,
      workspaces: {} as never,
      sessions: {} as never,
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
      storage: {} as never,
      background: {} as never,
      models: {} as never,
      notifications: {} as never,
      pages: { emit() {} },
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
    opened,
    result,
    action: { ...context, actionId: "authorize" } satisfies SpiritDesktopActionContext,
  };
}

function browserReturning(query: (state: string) => string) {
  const responses: Promise<Response>[] = [];
  let authorizationUrl: URL | undefined;
  return {
    responses,
    get authorizationUrl() {
      return authorizationUrl;
    },
    async openExternal(url: string) {
      authorizationUrl = new URL(url);
      const redirect = authorizationUrl.searchParams.get("redirect_uri")!;
      const state = authorizationUrl.searchParams.get("state")!;
      responses.push(fetch(`${redirect}?${query(state)}`));
    },
  };
}

test("MCP transport and authorization agree on the OAuth resource and credential slot", async () => {
  const mcp = JSON.parse(await readFile(new URL("../mcp.json", import.meta.url), "utf8"));
  const { manifest } = JSON.parse(
    await readFile(new URL("../spirit-extension.json", import.meta.url), "utf8"),
  );
  const { resource, credentialSlot, issPolicy } = VERCEL_OAUTH_CONFIG;
  const { transport } = mcp.servers.vercel;
  assert.equal(issPolicy, "optional");
  assert.equal(new URL(transport.url).href, resource);
  assert.deepEqual(manifest.secretSlots, [credentialSlot]);
  assert.deepEqual(manifest.contributes.authorizations[0].secretSlots, [credentialSlot]);
  assert.equal(
    transport.headers.Authorization,
    `Bearer \${extension-secret:${credentialSlot}:accessToken}`,
  );
});

test("authorizes via Vercel OAuth endpoints (with or without iss), stores the ID token accountLabel, and never leaks secrets", async () => {
  const validIdToken = idToken({
    iss: VERCEL_OAUTH_ISSUER,
    aud: VERCEL_OAUTH_CLIENT_ID,
    preferred_username: "fixture-account",
  });

  for (const buildQuery of [
    (state: string) => `state=${state}&code=private-code`,
    (state: string) => `state=${state}&iss=${encodedIssuer}&code=private-code`,
  ]) {
    const f = fixture();
    const tokenRequests: URLSearchParams[] = [];
    const browser = browserReturning(buildQuery);

    const extension = createVercelExtension(f.context, {
      now: () => NOW,
      openExternal: browser.openExternal,
      fetch: async (input, init) => {
        assert.equal(String(input), VERCEL_OAUTH_TOKEN_URL);
        tokenRequests.push(init?.body as URLSearchParams);
        return json({
          access_token: "private-access-token",
          refresh_token: "private-refresh-token",
          id_token: validIdToken,
          expires_in: 3600,
        });
      },
    });

    const first = extension.actions.authorize(f.action);
    assert.equal(extension.actions.authorize(f.action), first);
    assert.deepEqual(await first, { connected: true });
    assert.equal((await browser.responses[0]).status, 200);
    assert.equal(
      browser.authorizationUrl
        ? browser.authorizationUrl.origin + browser.authorizationUrl.pathname
        : undefined,
      VERCEL_OAUTH_AUTHORIZATION_URL,
    );
    assert.equal(browser.authorizationUrl?.searchParams.get("client_id"), VERCEL_OAUTH_CLIENT_ID);
    assert.equal(browser.authorizationUrl?.searchParams.get("scope"), VERCEL_OAUTH_SCOPE);
    assert.equal(browser.authorizationUrl?.searchParams.get("resource"), VERCEL_MCP_RESOURCE);
    assert.equal(browser.authorizationUrl?.searchParams.get("code_challenge_method"), "S256");

    assert.deepEqual(JSON.parse(f.secrets.get(VERCEL_CREDENTIAL_SLOT)!), {
      accessToken: "private-access-token",
      refreshToken: "private-refresh-token",
      accessTokenExpiresAt: NOW + 3_600_000,
      refreshLeadMs: OAUTH_MCP_MAX_REFRESH_WINDOW_MS,
      accountLabel: "fixture-account",
    });
    const verifier = tokenRequests[0]?.get("code_verifier");
    assert.ok(verifier);
    assert.equal(tokenRequests[0]?.get("code"), "private-code");
    assert.equal(tokenRequests[0]?.get("resource"), VERCEL_MCP_RESOURCE);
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
  }
});

test("a missing or untrusted ID token only drops the account label", async () => {
  const f = fixture();
  const manager = createOAuthMcpCredentialManager(VERCEL_OAUTH_CONFIG, {
    secrets: f.context.secrets,
    fetch: async () => assert.fail("no token request was expected"),
    now: () => NOW,
  });
  for (const id_token of [
    undefined,
    idToken({ iss: VERCEL_OAUTH_ISSUER, aud: "other-client", preferred_username: "spoofed" }),
    idToken({
      iss: "https://example.test",
      aud: VERCEL_OAUTH_CLIENT_ID,
      preferred_username: "spoofed",
    }),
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
      refreshLeadMs: OAUTH_MCP_MAX_REFRESH_WINDOW_MS,
    });
  }
});

test("connected view surfaces the stored accountLabel and disconnect revokes both tokens", async () => {
  const f = fixture();
  f.secrets.set(
    VERCEL_CREDENTIAL_SLOT,
    JSON.stringify({
      accessToken: "stored-access",
      refreshToken: "stored-refresh",
      accessTokenExpiresAt: Date.now() + 3_600_000,
      accountLabel: "fixture-account",
    }),
  );
  const revoked: Array<[string | null, string | null, boolean]> = [];
  const extension = createVercelExtension(f.context, {
    fetch: async (input, init) => {
      assert.equal(String(input), VERCEL_OAUTH_REVOCATION_URL);
      const body = init?.body as URLSearchParams;
      revoked.push([body.get("token"), body.get("token_type_hint"), f.secrets.size === 0]);
      return new Response(null, { status: 200 });
    },
  });
  const action = extension.actions.authorize(f.action);
  await f.opened.promise;
  assert.deepEqual(f.states, [{ phase: "connected", accountLabel: "fixture-account" }]);
  f.result.resolve({ disconnect: true });
  assert.deepEqual(await action, { connected: false });
  assert.equal(f.secrets.size, 0);
  assert.deepEqual(revoked, [
    ["stored-refresh", "refresh_token", true],
    ["stored-access", "access_token", true],
  ]);
});
