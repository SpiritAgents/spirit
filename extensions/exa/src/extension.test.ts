import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "vitest";
import type {
  SpiritDesktopActionContext,
  SpiritDesktopViewSession,
  SpiritExtensionContext,
} from "@spiritagent/extension-sdk";
import { OAUTH_MCP_MAX_REFRESH_WINDOW_MS, type OAuthAuthorizationState } from "@spiritagent/oauth";

import { createExaExtension } from "./extension.js";
import {
  EXA_CREDENTIAL_SLOT,
  EXA_MCP_RESOURCE,
  EXA_OAUTH_AUTHORIZATION_URL,
  EXA_OAUTH_CLIENT_ID,
  EXA_OAUTH_CONFIG,
  EXA_OAUTH_ISSUER,
  EXA_OAUTH_REVOCATION_URL,
  EXA_OAUTH_SCOPE,
  EXA_OAUTH_TOKEN_URL,
} from "./oauth-config.js";

const NOW = 1_800_000_000_000;
const encodedIssuer = encodeURIComponent(EXA_OAUTH_ISSUER);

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
      id: "built-in/exa",
      name: "Exa",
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

async function until(check: () => boolean) {
  for (let attempt = 0; !check(); attempt++) {
    assert.ok(attempt < 400, "condition was not reached");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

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
  const { resource, credentialSlot, issPolicy } = EXA_OAUTH_CONFIG;
  const { transport } = mcp.servers.exa;
  assert.equal(issPolicy, "optional");
  assert.equal(new URL(transport.url).href, resource);
  assert.deepEqual(manifest.secretSlots, [credentialSlot]);
  assert.deepEqual(manifest.contributes.authorizations[0].secretSlots, [credentialSlot]);
  assert.equal(
    transport.headers.Authorization,
    `Bearer \${extension-secret?:${credentialSlot}:accessToken}`,
  );
});

test("authorization stores one Secret from the loopback code (with or without iss) and never shows credentials to the page", async () => {
  for (const buildQuery of [
    (state: string) => `state=${state}&iss=${encodedIssuer}&code=private-code`,
    (state: string) => `state=${state}&code=private-code`,
  ]) {
    const f = fixture();
    const tokenRequests: URLSearchParams[] = [];
    const browser = browserReturning(buildQuery);
    const extension = createExaExtension(f.context, {
      now: () => NOW,
      openExternal: browser.openExternal,
      fetch: async (input, init) => {
        assert.equal(String(input), EXA_OAUTH_TOKEN_URL);
        tokenRequests.push(init?.body as URLSearchParams);
        return json({
          access_token: "private-access-token",
          refresh_token: "private-refresh-token",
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
      EXA_OAUTH_AUTHORIZATION_URL,
    );
    assert.equal(browser.authorizationUrl?.searchParams.get("client_id"), EXA_OAUTH_CLIENT_ID);
    assert.equal(browser.authorizationUrl?.searchParams.get("scope"), EXA_OAUTH_SCOPE);
    assert.equal(browser.authorizationUrl?.searchParams.get("resource"), EXA_MCP_RESOURCE);
    assert.equal(browser.authorizationUrl?.searchParams.get("code_challenge_method"), "S256");

    assert.deepEqual(JSON.parse(f.secrets.get(EXA_CREDENTIAL_SLOT)!), {
      accessToken: "private-access-token",
      refreshToken: "private-refresh-token",
      accessTokenExpiresAt: NOW + 3_600_000,
      refreshLeadMs: OAUTH_MCP_MAX_REFRESH_WINDOW_MS,
    });
    assert.deepEqual(
      f.states.map((state) => state.phase),
      ["loading", "waiting"],
    );
    const verifier = tokenRequests[0]?.get("code_verifier");
    assert.ok(verifier);
    assert.equal(tokenRequests[0]?.get("code"), "private-code");
    assert.equal(tokenRequests[0]?.get("resource"), EXA_MCP_RESOURCE);
    const pageState = JSON.stringify(f.states);
    for (const secret of [
      verifier,
      "private-code",
      "private-access-token",
      "private-refresh-token",
    ]) {
      assert.ok(!pageState.includes(secret));
    }
  }
});

test("a denied browser authorization stays visible and stores nothing", async () => {
  const f = fixture();
  const browser = browserReturning(
    (state) => `state=${state}&iss=${encodedIssuer}&error=access_denied`,
  );
  const extension = createExaExtension(f.context, {
    openExternal: browser.openExternal,
    fetch: async () => assert.fail("a denied authorization must not request tokens"),
  });
  const action = extension.actions.authorize(f.action);
  await until(() => f.states.at(-1)?.phase === "error");
  assert.equal((await browser.responses[0]).status, 400);
  f.result.resolve({ dismissed: true });
  assert.deepEqual(await action, { connected: false });
  assert.equal(f.secrets.size, 0);
});

test("an authorization callback with a mismatched or empty issuer shows an error and stores nothing", async () => {
  for (const query of [
    (state: string) =>
      `state=${state}&iss=${encodeURIComponent("https://example.test")}&code=private-code`,
    (state: string) => `state=${state}&iss=&code=private-code`,
  ]) {
    const f = fixture();
    const browser = browserReturning(query);
    const extension = createExaExtension(f.context, {
      openExternal: browser.openExternal,
      fetch: async () => assert.fail("an issuer mismatch must not request tokens"),
    });
    const action = extension.actions.authorize(f.action);
    await until(() => f.states.at(-1)?.phase === "error");
    assert.equal((await browser.responses[0]).status, 400);
    f.result.resolve({ dismissed: true });
    assert.deepEqual(await action, { connected: false });
    assert.equal(f.secrets.size, 0);
  }
});

test("cancelling the view releases the loopback listener", async () => {
  const f = fixture();
  let authorizationUrl: string | undefined;
  const extension = createExaExtension(f.context, {
    openExternal: async (url) => {
      authorizationUrl = url;
    },
    fetch: async () => assert.fail("a cancelled authorization must not request tokens"),
  });
  const action = extension.actions.authorize(f.action);
  await until(() => authorizationUrl !== undefined);
  f.result.resolve({ dismissed: true });
  assert.deepEqual(await action, { connected: false });
  const redirect = new URL(authorizationUrl!).searchParams.get("redirect_uri")!;
  await assert.rejects(fetch(redirect));
  assert.equal(f.secrets.size, 0);
});

test("disconnect removes the credential first and revokes both tokens", async () => {
  const f = fixture();
  f.secrets.set(
    EXA_CREDENTIAL_SLOT,
    JSON.stringify({
      accessToken: "stored-access",
      refreshToken: "stored-refresh",
      accessTokenExpiresAt: Date.now() + 3_600_000,
    }),
  );
  const revoked: Array<[string | null, string | null, boolean]> = [];
  const extension = createExaExtension(f.context, {
    fetch: async (input, init) => {
      assert.equal(String(input), EXA_OAUTH_REVOCATION_URL);
      const body = init?.body as URLSearchParams;
      revoked.push([body.get("token"), body.get("token_type_hint"), f.secrets.size === 0]);
      return new Response(null, {
        status: body.get("token_type_hint") === "access_token" ? 503 : 200,
      });
    },
  });
  const action = extension.actions.authorize(f.action);
  await f.opened.promise;
  assert.deepEqual(f.states, [{ phase: "connected" }]);
  f.result.resolve({ disconnect: true });
  assert.deepEqual(await action, { connected: false });
  assert.equal(f.secrets.size, 0);
  assert.deepEqual(revoked, [
    ["stored-refresh", "refresh_token", true],
    ["stored-access", "access_token", true],
  ]);
});

test("corrupt credentials still open management so the user can disconnect", async () => {
  const f = fixture();
  f.secrets.set(EXA_CREDENTIAL_SLOT, "not json");
  const extension = createExaExtension(f.context, {
    fetch: async () => assert.fail("unreadable credentials cannot be revoked"),
  });
  const action = extension.actions.authorize(f.action);
  await f.opened.promise;
  const state = f.states.at(-1);
  assert.equal(state?.phase, "error");
  assert.equal(state.canDisconnect, true);
  f.result.resolve({ disconnect: true });
  assert.deepEqual(await action, { connected: false });
  assert.equal(f.secrets.size, 0);
});
