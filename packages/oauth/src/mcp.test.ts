import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createConnection } from "node:net";
import { afterEach, test, vi } from "vitest";

import type {
  SpiritDesktopActionContext,
  SpiritDesktopViewSession,
  SpiritExtensionContext,
} from "@spiritagent/extension-sdk";

import {
  InvalidOAuthMcpCredentialsError,
  OAUTH_MCP_DEFAULT_CREDENTIAL_SLOT,
  OAUTH_MCP_MAX_REFRESH_WINDOW_MS,
  OAUTH_MCP_MIN_REFRESH_WINDOW_MS,
  OAuthMcpError,
  buildOAuthMcpAuthorizationUrl,
  computeOAuthMcpRefreshLeadMs,
  createOAuthMcpAuthorizationRequest,
  createOAuthMcpCredentialManager,
  createOAuthMcpExtension,
  createOAuthMcpRefreshScheduler,
  exchangeOAuthMcpAuthorizationCode,
  isRetriableOAuthMcpHttpStatus,
  listenForOAuthMcpAuthorizationCode,
  oauthMcpAccessTokenNeedsRefresh,
  oauthMcpCredentialsFromTokenResponse,
  readUsernameFromIdToken,
  refreshOAuthMcpAccessToken,
  revokeOAuthMcpToken,
  type OAuthMcpConfig,
} from "./mcp.js";
import type { OAuthAuthorizationState } from "./ui.js";

const NOW = 1_800_000_000_000;

function acmeConfig(
  overrides: {
    issPolicy?: "required" | "optional";
    redirectHost?: string;
    redirectPath?: string;
    extractAccountLabel?: OAuthMcpConfig["extractAccountLabel"];
  } = {},
): OAuthMcpConfig {
  return {
    displayName: "Acme",
    clientId: "https://client.example.test/oauth/client-metadata.json",
    authorizationUrl: "https://auth.example.test/oauth/authorize",
    tokenUrl: "https://auth.example.test/oauth/token",
    revocationUrl: "https://auth.example.test/oauth/revoke",
    issuer: "https://auth.example.test",
    issPolicy: overrides.issPolicy ?? "required",
    scope: "mcp:tools",
    resource: "https://mcp.example.test/mcp",
    ...(overrides.redirectHost ? { redirectHost: overrides.redirectHost } : {}),
    ...(overrides.redirectPath !== undefined ? { redirectPath: overrides.redirectPath } : {}),
    ...(overrides.extractAccountLabel
      ? { extractAccountLabel: overrides.extractAccountLabel }
      : {}),
  };
}

function makeJwt(claims: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return `${header}.${payload}.signature`;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function until(check: () => boolean) {
  for (let attempt = 0; !check(); attempt += 1) {
    assert.ok(attempt < 400, "condition was not reached");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function createSecretsFixture() {
  const store = new Map<string, string>();
  let queue: Promise<unknown> = Promise.resolve();
  const secrets: SpiritExtensionContext["secrets"] = {
    async get(key) {
      return store.get(key);
    },
    async has(key) {
      return store.has(key);
    },
    async set(key, value) {
      store.set(key, value);
    },
    update(key, updater) {
      const run = queue.then(async () => {
        const next = await updater(store.get(key));
        if (next === undefined) store.delete(key);
        else store.set(key, next);
        return next;
      });
      queue = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },
    async delete(key) {
      store.delete(key);
    },
  };
  return { store, secrets };
}

function createExtensionFixture() {
  const { store: secrets, secrets: secretsApi } = createSecretsFixture();
  const controller = new AbortController();
  const opened = deferred<SpiritDesktopViewSession>();
  const result = deferred<unknown>();
  const states: OAuthAuthorizationState[] = [];
  const logs: string[] = [];
  const context: SpiritExtensionContext = {
    extension: {
      id: "built-in/acme",
      name: "Acme",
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
    log(message) {
      logs.push(message);
    },
    host: {
      ui: {
        async open(_id, params) {
          states.push(params as OAuthAuthorizationState);
          const view: SpiritDesktopViewSession = {
            requestId: "view-1",
            result: result.promise,
            update(nextParams: unknown) {
              states.push(nextParams as OAuthAuthorizationState);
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
    secrets: secretsApi,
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
    logs,
    opened,
    result,
    controller,
    action: { ...context, actionId: "authorize" } satisfies SpiritDesktopActionContext,
  };
}

function browserReturning(query: (state: string) => string) {
  const responses: Promise<Response>[] = [];
  return {
    responses,
    async openExternal(url: string) {
      const authorization = new URL(url);
      const redirect = authorization.searchParams.get("redirect_uri")!;
      const state = authorization.searchParams.get("state")!;
      responses.push(fetch(`${redirect}?${query(state)}`));
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

test("PKCE request generation and authorization URL construction include resource only when configured", () => {
  const request = createOAuthMcpAuthorizationRequest();
  assert.ok(request.state.length >= 16);
  assert.ok(request.codeVerifier.length >= 32);
  assert.equal(
    request.codeChallenge,
    createHash("sha256").update(request.codeVerifier).digest("base64url"),
  );

  const withResource = new URL(
    buildOAuthMcpAuthorizationUrl(acmeConfig(), {
      redirectUri: "http://127.0.0.1:4321/callback",
      state: request.state,
      codeChallenge: request.codeChallenge,
    }),
  );
  assert.equal(
    withResource.origin + withResource.pathname,
    "https://auth.example.test/oauth/authorize",
  );
  assert.equal(withResource.searchParams.get("response_type"), "code");
  assert.equal(withResource.searchParams.get("client_id"), acmeConfig().clientId);
  assert.equal(withResource.searchParams.get("redirect_uri"), "http://127.0.0.1:4321/callback");
  assert.equal(withResource.searchParams.get("scope"), "mcp:tools");
  assert.equal(withResource.searchParams.get("state"), request.state);
  assert.equal(withResource.searchParams.get("code_challenge"), request.codeChallenge);
  assert.equal(withResource.searchParams.get("code_challenge_method"), "S256");
  assert.equal(withResource.searchParams.get("resource"), "https://mcp.example.test/mcp");

  const configWithoutResource = acmeConfig();
  delete configWithoutResource.resource;
  const withoutResource = new URL(
    buildOAuthMcpAuthorizationUrl(configWithoutResource, {
      redirectUri: "http://127.0.0.1:4321/callback",
      state: request.state,
      codeChallenge: request.codeChallenge,
    }),
  );
  assert.equal(withoutResource.searchParams.has("resource"), false);
});

test("loopback listener ignores mismatched state/path/method and enforces RFC 9207 required iss policy", async () => {
  const config = acmeConfig({ issPolicy: "required" });
  const encodedIssuer = encodeURIComponent(config.issuer);
  const controller = new AbortController();
  const callback = await listenForOAuthMcpAuthorizationCode(config, {
    state: "expected-state",
    signal: controller.signal,
  });

  // Wrong path & wrong method return 404 without settling.
  const wrongPath = await fetch(new URL("/other", callback.redirectUri));
  assert.equal(wrongPath.status, 404);
  assert.equal(wrongPath.headers.get("content-type"), "text/plain; charset=utf-8");
  assert.equal(wrongPath.headers.get("cache-control"), "no-store");

  const wrongMethod = await fetch(callback.redirectUri, { method: "POST" });
  assert.equal(wrongMethod.status, 404);

  // Mismatched state returns 400 without closing listener.
  const badState = await fetch(
    `${callback.redirectUri}?state=wrong&iss=${encodedIssuer}&code=ignored`,
  );
  assert.equal(badState.status, 400);

  // Valid state and matching single iss succeeds.
  const ok = await fetch(
    `${callback.redirectUri}?state=expected-state&iss=${encodedIssuer}&code=good-code`,
  );
  assert.equal(ok.status, 200);
  assert.equal(await callback.code, "good-code");
});

test("loopback listener enforces required, optional, and duplicate iss checks", async () => {
  const requiredConfig = acmeConfig({ issPolicy: "required" });
  const optionalConfig = acmeConfig({ issPolicy: "optional" });
  const encodedIssuer = encodeURIComponent(requiredConfig.issuer);

  // Missing iss rejected when required.
  {
    const controller = new AbortController();
    const callback = await listenForOAuthMcpAuthorizationCode(requiredConfig, {
      state: "s1",
      signal: controller.signal,
    });
    const rejection = assert.rejects(callback.code, /unexpected issuer/);
    const res = await fetch(`${callback.redirectUri}?state=s1&code=c1`);
    assert.equal(res.status, 400);
    await rejection;
  }

  // Duplicate iss rejected even when both match or under optional policy.
  for (const cfg of [requiredConfig, optionalConfig]) {
    const controller = new AbortController();
    const callback = await listenForOAuthMcpAuthorizationCode(cfg, {
      state: "s-dup",
      signal: controller.signal,
    });
    const rejection = assert.rejects(callback.code, /unexpected issuer/);
    const res = await fetch(
      `${callback.redirectUri}?state=s-dup&iss=${encodedIssuer}&iss=${encodedIssuer}&code=c-dup`,
    );
    assert.equal(res.status, 400);
    await rejection;
  }

  // Optional policy accepts omitted iss and rejects mismatched iss.
  {
    const controller = new AbortController();
    const callback = await listenForOAuthMcpAuthorizationCode(optionalConfig, {
      state: "s-opt-ok",
      signal: controller.signal,
    });
    const res = await fetch(`${callback.redirectUri}?state=s-opt-ok&code=c-opt`);
    assert.equal(res.status, 200);
    assert.equal(await callback.code, "c-opt");
  }
  {
    const controller = new AbortController();
    const callback = await listenForOAuthMcpAuthorizationCode(optionalConfig, {
      state: "s-opt-bad",
      signal: controller.signal,
    });
    const rejection = assert.rejects(callback.code, /unexpected issuer/);
    const res = await fetch(
      `${callback.redirectUri}?state=s-opt-bad&iss=${encodeURIComponent("https://evil.example.test")}&code=c-opt`,
    );
    assert.equal(res.status, 400);
    await rejection;
  }
});

test("aborting the loopback listener rejects and releases the port", async () => {
  const controller = new AbortController();
  const callback = await listenForOAuthMcpAuthorizationCode(acmeConfig(), {
    state: "s-abort",
    signal: controller.signal,
  });
  controller.abort();
  await assert.rejects(callback.code, /cancelled/);
  await assert.rejects(fetch(callback.redirectUri));
});

test("token exchange, refresh, revocation, and retriable error classification", async () => {
  const config = acmeConfig();
  assert.equal(isRetriableOAuthMcpHttpStatus(429), true);
  assert.equal(isRetriableOAuthMcpHttpStatus(503), true);
  assert.equal(isRetriableOAuthMcpHttpStatus(400), false);

  const exchanged = await exchangeOAuthMcpAuthorizationCode(config, {
    fetch: async (input, init) => {
      assert.equal(String(input), config.tokenUrl);
      const body = init?.body as URLSearchParams;
      assert.equal(body.get("grant_type"), "authorization_code");
      assert.equal(body.get("code"), "auth-code");
      assert.equal(body.get("code_verifier"), "verifier-1");
      assert.equal(body.get("resource"), config.resource);
      return jsonResponse({ access_token: "at-1", refresh_token: "rt-1", expires_in: 3600 });
    },
    code: "auth-code",
    redirectUri: "http://127.0.0.1:9999/callback",
    codeVerifier: "verifier-1",
  });
  assert.equal(exchanged.access_token, "at-1");

  await assert.rejects(
    refreshOAuthMcpAccessToken(config, {
      fetch: async () => jsonResponse({ error: "invalid_grant" }, 400),
      refreshToken: "expired-rt",
    }),
    (error: unknown) => {
      assert.ok(error instanceof OAuthMcpError);
      assert.equal(error.status, 401);
      return true;
    },
  );

  await assert.rejects(
    refreshOAuthMcpAccessToken(config, {
      fetch: async () => jsonResponse({ error: "server_error" }, 503),
      refreshToken: "rt-1",
    }),
    (error: unknown) => {
      assert.ok(error instanceof OAuthMcpError);
      assert.equal(error.status, 503);
      return true;
    },
  );

  const revokedParams: URLSearchParams[] = [];
  await revokeOAuthMcpToken(config, {
    fetch: async (input, init) => {
      assert.equal(String(input), config.revocationUrl);
      revokedParams.push(init?.body as URLSearchParams);
      return new Response(null, { status: 200 });
    },
    token: "rt-1",
    hint: "refresh_token",
  });
  assert.equal(revokedParams[0]?.get("token"), "rt-1");
  assert.equal(revokedParams[0]?.get("token_type_hint"), "refresh_token");

  // Omitting revocationUrl makes revocation a clean no-op.
  const noRevokeConfig = acmeConfig();
  delete noRevokeConfig.revocationUrl;
  await revokeOAuthMcpToken(noRevokeConfig, {
    fetch: async () => assert.fail("must not fetch when revocationUrl is omitted"),
    token: "rt-1",
    hint: "refresh_token",
  });
});

test("readUsernameFromIdToken validates issuer, audience, and preferred_username", () => {
  const opts = { issuer: "https://auth.example.test", clientId: "client-1" };
  assert.equal(
    readUsernameFromIdToken(
      makeJwt({ iss: opts.issuer, aud: "client-1", preferred_username: " demo-user " }),
      opts,
    ),
    "demo-user",
  );
  assert.equal(
    readUsernameFromIdToken(
      makeJwt({ iss: opts.issuer, aud: ["other", "client-1"], preferred_username: "team-user" }),
      opts,
    ),
    "team-user",
  );
  assert.equal(
    readUsernameFromIdToken(
      makeJwt({ iss: "https://other.example.test", aud: "client-1", preferred_username: "bad" }),
      opts,
    ),
    undefined,
  );
  assert.equal(
    readUsernameFromIdToken(
      makeJwt({ iss: opts.issuer, aud: "wrong-client", preferred_username: "bad" }),
      opts,
    ),
    undefined,
  );
  assert.equal(readUsernameFromIdToken("not-a-jwt", opts), undefined);
  assert.equal(readUsernameFromIdToken(undefined, opts), undefined);
});

test("credential manager handles refresh lead bounds, fallback refresh token, peer rotation, 401 retirement, and corrupt JSON", async () => {
  assert.equal(computeOAuthMcpRefreshLeadMs(3600), OAUTH_MCP_MAX_REFRESH_WINDOW_MS);
  assert.equal(computeOAuthMcpRefreshLeadMs(3), OAUTH_MCP_MIN_REFRESH_WINDOW_MS);
  assert.equal(computeOAuthMcpRefreshLeadMs(1), 500);

  const config = acmeConfig({
    extractAccountLabel: (token) =>
      readUsernameFromIdToken(token.id_token, {
        issuer: "https://auth.example.test",
        clientId: "https://client.example.test/oauth/client-metadata.json",
      }),
  });

  const { store, secrets } = createSecretsFixture();
  let currentTime = NOW;
  let refreshCalls = 0;
  let nextRefreshResponse: () => Promise<Response> = async () =>
    jsonResponse({
      access_token: "access-2",
      // Omit refresh_token to verify fallback retention.
      expires_in: 3600,
    });

  const manager = createOAuthMcpCredentialManager(config, {
    secrets,
    now: () => currentTime,
    fetch: async () => {
      refreshCalls += 1;
      return nextRefreshResponse();
    },
  });

  const stored = await manager.store({
    access_token: "access-1",
    refresh_token: "refresh-1",
    id_token: makeJwt({
      iss: config.issuer,
      aud: config.clientId,
      preferred_username: "alice",
    }),
    expires_in: 3600,
  });
  assert.equal(stored.accountLabel, "alice");
  assert.equal(oauthMcpAccessTokenNeedsRefresh(stored, NOW), false);

  // Move inside the refresh window and verify fallback refresh token + preserved accountLabel.
  currentTime = NOW + 3_100_000;
  assert.equal(oauthMcpAccessTokenNeedsRefresh(stored, currentTime), true);
  const refreshed = await manager.read();
  assert.equal(refreshCalls, 1);
  assert.equal(refreshed?.accessToken, "access-2");
  assert.equal(refreshed?.refreshToken, "refresh-1");
  assert.equal(refreshed?.accountLabel, "alice");

  // Concurrent reads do not double-refresh (peer rotation check under atomic update lock).
  currentTime += 3_100_000;
  const gate = deferred<void>();
  nextRefreshResponse = async () => {
    await gate.promise;
    return jsonResponse({ access_token: "access-3", refresh_token: "refresh-3", expires_in: 3600 });
  };
  const firstRead = manager.read();
  const secondRead = manager.read();
  gate.resolve();
  const [r1, r2] = await Promise.all([firstRead, secondRead]);
  assert.equal(refreshCalls, 2);
  assert.equal(r1?.accessToken, "access-3");
  assert.equal(r2?.accessToken, "access-3");

  // Transient error returns still-valid token by default, throws when allowValidTokenOnRefreshFailure is false.
  currentTime += 3_100_000;
  nextRefreshResponse = async () => jsonResponse({ error: "server_error" }, 503);
  const fallbackRead = await manager.read();
  assert.equal(fallbackRead?.accessToken, "access-3");
  await assert.rejects(
    manager.read({ allowValidTokenOnRefreshFailure: false }),
    (error: unknown) => error instanceof OAuthMcpError && error.status === 503,
  );

  // Terminal 401 retires stored credentials atomically.
  nextRefreshResponse = async () => jsonResponse({ error: "invalid_grant" }, 400);
  await assert.rejects(
    manager.read(),
    (error: unknown) => error instanceof OAuthMcpError && error.status === 401,
  );
  assert.equal(store.size, 0);

  // Corrupt JSON throws InvalidOAuthMcpCredentialsError.
  store.set(OAUTH_MCP_DEFAULT_CREDENTIAL_SLOT, "{not-valid-json");
  await assert.rejects(manager.read(), InvalidOAuthMcpCredentialsError);

  // oauthMcpCredentialsFromTokenResponse rejects non-refreshable payload.
  assert.throws(
    () => oauthMcpCredentialsFromTokenResponse(config, { access_token: "only-access" }, NOW),
    OAuthMcpError,
  );
});

test("optional MCP auth retries at expiry, omits the expired token and recovers with the retained grant", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  const { store, secrets } = createSecretsFixture();
  const config = { ...acmeConfig(), allowKeylessFallback: true, maxRefreshLeadMs: 120_000 };
  const attempts: Array<string | null> = [];
  const manager = createOAuthMcpCredentialManager(config, {
    secrets,
    fetch: async (_, init) => {
      assert.ok(init?.body instanceof URLSearchParams);
      attempts.push(init.body.get("refresh_token"));
      return attempts.length < 3
        ? jsonResponse({}, 503)
        : jsonResponse({ access_token: "new", refresh_token: "rotated", expires_in: 600 });
    },
  });
  const initial = await manager.store({
    access_token: "old",
    refresh_token: "grant",
    expires_in: 3600,
  });
  assert.equal(initial.refreshLeadMs, 120_000);
  vi.setSystemTime(initial.accessTokenExpiresAt - 10_000);
  const scheduler = createOAuthMcpRefreshScheduler(config, {
    signal: new AbortController().signal,
    read: () => manager.read({ allowValidTokenOnRefreshFailure: false }),
  });
  const stored = () => JSON.parse(store.get(OAUTH_MCP_DEFAULT_CREDENTIAL_SLOT)!);
  scheduler.start();
  await vi.advanceTimersByTimeAsync(9_999);
  assert.deepEqual(attempts, ["grant"]);
  assert.equal(stored().accessToken, "old");
  await vi.advanceTimersByTimeAsync(1);
  assert.deepEqual(attempts, ["grant", "grant"]);
  assert.equal("accessToken" in stored(), false);
  assert.equal(stored().refreshToken, "grant");
  const required = createOAuthMcpCredentialManager(acmeConfig(), {
    secrets,
    fetch: async () => assert.fail("required credentials must contain an access token"),
  });
  await assert.rejects(required.read(), InvalidOAuthMcpCredentialsError);
  await vi.advanceTimersByTimeAsync(119_999);
  assert.equal(attempts.length, 2);
  await vi.advanceTimersByTimeAsync(1);
  assert.deepEqual(attempts, ["grant", "grant", "grant"]);
  assert.equal(stored().accessToken, "new");
  assert.equal(stored().refreshToken, "rotated");
  scheduler.dispose();
});

test("refresh scheduler backs off exponentially on transient errors and stops on abort", async () => {
  vi.useFakeTimers();
  const controller = new AbortController();
  const logs: string[] = [];
  let reads = 0;

  const scheduler = createOAuthMcpRefreshScheduler(acmeConfig(), {
    signal: controller.signal,
    log: (message) => logs.push(message),
    read: async () => {
      reads += 1;
      throw new OAuthMcpError("Acme is temporarily unavailable. Try again.", 503);
    },
  });

  scheduler.start();
  await vi.advanceTimersByTimeAsync(0);
  assert.equal(reads, 1);
  assert.equal(logs.length, 1);

  // First retry after 60s.
  await vi.advanceTimersByTimeAsync(59_999);
  assert.equal(reads, 1);
  await vi.advanceTimersByTimeAsync(1);
  assert.equal(reads, 2);

  // Second retry after 120s.
  await vi.advanceTimersByTimeAsync(119_999);
  assert.equal(reads, 2);
  await vi.advanceTimersByTimeAsync(1);
  assert.equal(reads, 3);

  // Aborting stops all future retries.
  controller.abort();
  await vi.advanceTimersByTimeAsync(15 * 60_000);
  assert.equal(reads, 3);
  scheduler.dispose();
});

test("createOAuthMcpExtension handles end-to-end authorization, deduplication, timeout, and disconnect with revocation", async () => {
  const config = acmeConfig({
    extractAccountLabel: (token) =>
      readUsernameFromIdToken(token.id_token, {
        issuer: "https://auth.example.test",
        clientId: "https://client.example.test/oauth/client-metadata.json",
      }),
  });
  const encodedIssuer = encodeURIComponent(config.issuer);

  // End-to-end authorization + concurrent deduplication + no secrets leaked to view state.
  {
    const f = createExtensionFixture();
    const browser = browserReturning(
      (state) => `state=${state}&iss=${encodedIssuer}&code=secret-code`,
    );
    const extension = createOAuthMcpExtension(config, f.context, {
      now: () => NOW,
      openExternal: browser.openExternal,
      fetch: async () =>
        jsonResponse({
          access_token: "secret-access",
          refresh_token: "secret-refresh",
          id_token: makeJwt({
            iss: config.issuer,
            aud: config.clientId,
            preferred_username: "demo-account",
          }),
          expires_in: 3600,
        }),
    });

    const first = extension.actions.authorize(f.action);
    assert.equal(extension.actions.authorize(f.action), first);
    assert.deepEqual(await first, { connected: true });
    assert.equal((await browser.responses[0])?.status, 200);
    assert.deepEqual(
      f.states.map((state) => state.phase),
      ["loading", "waiting"],
    );
    const serializedStates = JSON.stringify(f.states);
    assert.ok(!serializedStates.includes("secret-code"));
    assert.ok(!serializedStates.includes("secret-access"));
    assert.ok(!serializedStates.includes("secret-refresh"));

    const stored = JSON.parse(f.secrets.get(OAUTH_MCP_DEFAULT_CREDENTIAL_SLOT)!);
    assert.equal(stored.accountLabel, "demo-account");
    extension.dispose();
  }

  // Timeout surfaces error state and closes cleanly.
  {
    const f = createExtensionFixture();
    const extension = createOAuthMcpExtension(config, f.context, {
      authorizationTimeoutMs: 50,
      openExternal: async () => {},
      fetch: async () => assert.fail("must not exchange on timeout"),
    });
    const pending = extension.actions.authorize(f.action);
    await until(() => f.states.at(-1)?.phase === "error");
    assert.deepEqual(f.states.at(-1), {
      phase: "error",
      message: "Acme authorization timed out. Try again.",
    });
    f.result.resolve({ dismissed: true });
    assert.deepEqual(await pending, { connected: false });
    extension.dispose();
  }

  // Connected view shows accountLabel, disconnect removes secret first and revokes tokens.
  {
    const f = createExtensionFixture();
    f.secrets.set(
      OAUTH_MCP_DEFAULT_CREDENTIAL_SLOT,
      JSON.stringify({
        accessToken: "stored-access",
        refreshToken: "stored-refresh",
        accessTokenExpiresAt: Date.now() + 3_600_000,
        accountLabel: "demo-account",
      }),
    );
    const revoked: Array<[string | null, string | null, boolean]> = [];
    const extension = createOAuthMcpExtension(config, f.context, {
      fetch: async (_input, init) => {
        const body = init?.body as URLSearchParams;
        revoked.push([body.get("token"), body.get("token_type_hint"), f.secrets.size === 0]);
        return new Response(null, {
          status: body.get("token_type_hint") === "access_token" ? 503 : 200,
        });
      },
    });
    const pending = extension.actions.authorize(f.action);
    await f.opened.promise;
    assert.deepEqual(f.states, [{ phase: "connected", accountLabel: "demo-account" }]);
    f.result.resolve({ disconnect: true });
    assert.deepEqual(await pending, { connected: false });
    assert.equal(f.secrets.size, 0);
    assert.deepEqual(revoked, [
      ["stored-refresh", "refresh_token", true],
      ["stored-access", "access_token", true],
    ]);
    assert.deepEqual(f.logs, [
      "Acme access_token revocation failed; the local credential was removed.",
    ]);
    extension.dispose();
  }
});

test("loopback listener validates loopback redirectHost, formats IPv6, and rejects malformed request URLs without crashing", async () => {
  const controller = new AbortController();

  for (const badHost of ["0.0.0.0", "192.168.1.5", "example.test"]) {
    await assert.rejects(
      listenForOAuthMcpAuthorizationCode(acmeConfig({ redirectHost: badHost }), {
        state: "s-bad-host",
        signal: controller.signal,
      }),
      (error) => error instanceof OAuthMcpError && /loopback address/.test(error.message),
    );
  }

  for (const badPath of [
    "@evil.example/callback",
    "callback",
    "//evil.example/callback",
    "/callback?x=1",
    "/callback#frag",
  ]) {
    await assert.rejects(
      listenForOAuthMcpAuthorizationCode(acmeConfig({ redirectPath: badPath }), {
        state: "s-bad-path",
        signal: controller.signal,
      }),
      (error) => error instanceof OAuthMcpError && /redirectPath/.test(error.message),
    );
  }

  // IPv6 loopback host is bracketed in redirectUri so URL parsing succeeds.
  {
    const ipv6Controller = new AbortController();
    const callback = await listenForOAuthMcpAuthorizationCode(
      acmeConfig({ redirectHost: "::1", issPolicy: "optional" }),
      {
        state: "s-ipv6",
        signal: ipv6Controller.signal,
      },
    );
    assert.match(callback.redirectUri, /^http:\/\/\[::1\]:\d+\/callback$/);
    const res = await fetch(`${callback.redirectUri}?state=s-ipv6&code=ipv6-code`);
    assert.equal(res.status, 200);
    assert.equal(await callback.code, "ipv6-code");
  }

  // Malformed request-target returns 400 plain-text without crashing the server.
  {
    const rawController = new AbortController();
    const callback = await listenForOAuthMcpAuthorizationCode(
      acmeConfig({ issPolicy: "optional" }),
      {
        state: "s-raw",
        signal: rawController.signal,
      },
    );
    const port = Number(new URL(callback.redirectUri).port);
    const rawResponse = await new Promise<string>((resolve, reject) => {
      const socket = createConnection({ host: "127.0.0.1", port }, () => {
        socket.write("GET //[ HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n");
      });
      let data = "";
      socket.setEncoding("utf8");
      socket.on("data", (chunk) => {
        data += chunk;
      });
      socket.on("end", () => resolve(data));
      socket.on("error", reject);
    });
    assert.match(rawResponse, /^HTTP\/1\.1 400 /);
    assert.match(rawResponse, /Bad request\./);

    // Listener stays alive and handles the legitimate callback afterwards.
    const ok = await fetch(`${callback.redirectUri}?state=s-raw&code=after-malformed`);
    assert.equal(ok.status, 200);
    assert.equal(await callback.code, "after-malformed");
  }
});

test("refresh scheduler clamps delays above 32-bit timer max so long-lived tokens do not hot-loop", async () => {
  vi.useFakeTimers();
  let reads = 0;
  const controller = new AbortController();
  const sixtyDaysMs = 60 * 24 * 60 * 60 * 1000;
  const scheduler = createOAuthMcpRefreshScheduler(acmeConfig(), {
    signal: controller.signal,
    now: () => NOW,
    read: async () => {
      reads += 1;
      return {
        accessToken: "long-lived-access",
        refreshToken: "long-lived-refresh",
        accessTokenExpiresAt: NOW + sixtyDaysMs,
        refreshLeadMs: OAUTH_MCP_MAX_REFRESH_WINDOW_MS,
      };
    },
  });

  scheduler.start();
  await vi.advanceTimersByTimeAsync(1_000);
  assert.equal(reads, 1);
  scheduler.dispose();
});

test("createOAuthMcpExtension closes loopback server immediately on openExternal failure and closes dialog on action abort", async () => {
  const config = acmeConfig({ issPolicy: "optional" });

  // openExternal failure releases the loopback port immediately without an unhandled rejection.
  {
    const f = createExtensionFixture();
    let capturedRedirectUri = "";
    const extension = createOAuthMcpExtension(config, f.context, {
      openExternal: async (url) => {
        capturedRedirectUri = new URL(url).searchParams.get("redirect_uri") ?? "";
        throw new Error("browser launch failed");
      },
      fetch: async () => assert.fail("must not exchange tokens after openExternal failure"),
    });
    const pending = extension.actions.authorize(f.action);
    await until(() => f.states.at(-1)?.phase === "error");
    assert.ok(capturedRedirectUri);
    // While the error dialog is still open, the loopback listener must already be closed.
    await assert.rejects(fetch(capturedRedirectUri));
    f.result.resolve({ dismissed: true });
    assert.deepEqual(await pending, { connected: false });
    extension.dispose();
  }

  // External action.signal abort closes the view cleanly.
  {
    const f = createExtensionFixture();
    const actionAbort = new AbortController();
    const action: SpiritDesktopActionContext = { ...f.action, signal: actionAbort.signal };
    const extension = createOAuthMcpExtension(config, f.context, {
      openExternal: async () => {
        actionAbort.abort();
      },
      fetch: async () => assert.fail("must not exchange tokens after action abort"),
    });
    const outcome = await extension.actions.authorize(action);
    assert.deepEqual(outcome, { connected: false });
    assert.deepEqual(await f.result.promise, { dismissed: true });
    extension.dispose();
  }
});

test("credential manager caches valid credentials in memory and invalidates on refresh, clear, and 401", async () => {
  let currentTime = NOW;
  const { store, secrets } = createSecretsFixture();
  let getCalls = 0;
  const countedSecrets: SpiritExtensionContext["secrets"] = {
    ...secrets,
    async get(key) {
      getCalls += 1;
      return secrets.get(key);
    },
  };
  let nextRefresh = async () =>
    jsonResponse({ access_token: "access-2", refresh_token: "refresh-2", expires_in: 3600 });
  const manager = createOAuthMcpCredentialManager(acmeConfig(), {
    secrets: countedSecrets,
    now: () => currentTime,
    fetch: async () => nextRefresh(),
  });

  // Storing populates the cache so repeated reads avoid OS keyring IPC.
  await manager.store({
    access_token: "access-1",
    refresh_token: "refresh-1",
    expires_in: 3600,
  });
  for (let i = 0; i < 10; i += 1) {
    const creds = await manager.read();
    assert.equal(creds?.accessToken, "access-1");
  }
  assert.equal(getCalls, 0);

  // Moving into the refresh window refreshes and updates the cache.
  currentTime += 3_100_000;
  const refreshed = await manager.read();
  assert.equal(refreshed?.accessToken, "access-2");
  const afterRefreshGets = getCalls;
  for (let i = 0; i < 5; i += 1) {
    const creds = await manager.read();
    assert.equal(creds?.accessToken, "access-2");
  }
  assert.equal(getCalls, afterRefreshGets);

  // Terminal 401 retires stored credentials and clears the cache.
  currentTime += 3_100_000;
  nextRefresh = async () => jsonResponse({ error: "invalid_grant" }, 400);
  await assert.rejects(
    manager.read(),
    (error: unknown) => error instanceof OAuthMcpError && error.status === 401,
  );
  assert.equal(store.size, 0);
  assert.equal(await manager.read(), undefined);

  // clear() invalidates cached credentials cleanly.
  await manager.store({
    access_token: "access-3",
    refresh_token: "refresh-3",
    expires_in: 3600,
  });
  assert.equal((await manager.read())?.accessToken, "access-3");
  await manager.clear();
  assert.equal(await manager.read(), undefined);

  // A concurrent lock-free read() started while clear() or store() is deleting/writing
  // must never resurrect a deleted or stale token in the in-memory cache.
  {
    const rawStore = new Map<string, string>();
    const readGate = deferred<void>();
    const deleteGate = deferred<void>();
    let holdNextGet = false;
    const racingSecrets: SpiritExtensionContext["secrets"] = {
      async get(key) {
        const val = rawStore.get(key);
        if (holdNextGet) {
          holdNextGet = false;
          await readGate.promise;
        }
        return val;
      },
      async has(key) {
        return rawStore.has(key);
      },
      async set(key, value) {
        rawStore.set(key, value);
      },
      async delete(key) {
        rawStore.delete(key);
      },
      async update(key, updater) {
        const next = await updater(rawStore.get(key));
        await deleteGate.promise;
        if (next === undefined) rawStore.delete(key);
        else rawStore.set(key, next);
        return next;
      },
    };
    const racingManager = createOAuthMcpCredentialManager(acmeConfig(), {
      secrets: racingSecrets,
      now: () => NOW,
      fetch: async () => assert.fail("unexpected refresh"),
    });
    await racingManager.store({
      access_token: "stale-at",
      refresh_token: "stale-rt",
      expires_in: 3600,
    });
    const clearPromise = racingManager.clear();
    // Start a concurrent read after updater() ran but before storage deletion commits.
    holdNextGet = true;
    const midClearRead = racingManager.read();
    deleteGate.resolve();
    await clearPromise;
    readGate.resolve();
    await midClearRead;
    // Cache must NOT have resurrected the deleted token.
    assert.equal(await racingManager.read(), undefined);
  }
});

test("disconnected extensions do not poll the keyring on a 60s loop and resume refresh after authorization", async () => {
  vi.useFakeTimers();
  const config = acmeConfig({ issPolicy: "optional" });
  const f = createExtensionFixture();
  let secretGetCalls = 0;
  const origGet = f.context.secrets.get.bind(f.context.secrets);
  f.context.secrets.get = async (key) => {
    secretGetCalls += 1;
    return origGet(key);
  };

  let refreshRequests = 0;
  const extension = createOAuthMcpExtension(config, f.context, {
    startBackgroundRefresh: true,
    now: () => NOW,
    openExternal: async (url) => {
      const parsed = new URL(url);
      const redirectUri = parsed.searchParams.get("redirect_uri")!;
      const state = parsed.searchParams.get("state")!;
      void fetch(`${redirectUri}?state=${encodeURIComponent(state)}&code=auth-code`);
    },
    fetch: async (_input, init) => {
      const body = init?.body as URLSearchParams;
      if (body.get("grant_type") === "authorization_code") {
        return jsonResponse({
          access_token: "fresh-at",
          refresh_token: "fresh-rt",
          expires_in: 600,
        });
      }
      if (body.get("grant_type") === "refresh_token") {
        refreshRequests += 1;
        return jsonResponse({
          access_token: "rotated-at",
          refresh_token: "rotated-rt",
          expires_in: 3600,
        });
      }
      return new Response(null, { status: 200 });
    },
  });

  // Initial startup check reads storage once and stays idle for 10 simulated minutes.
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  assert.equal(secretGetCalls, 1);

  // Authorizing restarts background refresh; disconnecting stops it without 60s polling.
  vi.useRealTimers();
  assert.deepEqual(await extension.actions.authorize(f.action), { connected: true });
  assert.equal(refreshRequests, 0);

  extension.dispose();
});
