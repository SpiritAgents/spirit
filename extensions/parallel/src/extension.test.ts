import assert from "node:assert/strict";
import { test } from "vitest";
import type {
  SpiritDesktopActionContext,
  SpiritDesktopViewSession,
  SpiritExtensionContext,
} from "@spiritagent/extension-sdk";

import { createParallelExtension, type ParallelAuthorizationState } from "./extension.js";
import { PARALLEL_CREDENTIAL_SLOT, PARALLEL_OAUTH_ISSUER } from "./oauth-config.js";

const NOW = 1_800_000_000_000;
const encodedIssuer = encodeURIComponent(PARALLEL_OAUTH_ISSUER);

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
  const states: ParallelAuthorizationState[] = [];
  const logs: string[] = [];
  const context: SpiritExtensionContext = {
    extension: {
      id: "built-in/parallel",
      name: "Parallel",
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
          states.push(params as ParallelAuthorizationState);
          const view = {
            requestId: "view",
            result: result.promise,
            update(params: unknown) {
              states.push(params as ParallelAuthorizationState);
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
    logs,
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

/** Plays the browser: follows the authorization URL back to the loopback redirect. */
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

test("authorization stores one Secret from the loopback code and never shows credentials to the page", async () => {
  const f = fixture();
  const tokenRequests: URLSearchParams[] = [];
  const browser = browserReturning(
    (state) => `state=${state}&iss=${encodedIssuer}&code=private-code`,
  );
  const extension = createParallelExtension(f.context, {
    now: () => NOW,
    openExternal: async (url) => {
      const authorization = new URL(url);
      assert.equal(
        authorization.origin + authorization.pathname,
        "https://platform.parallel.ai/getServiceKeys/authorize",
      );
      assert.equal(
        authorization.searchParams.get("client_id"),
        "https://spirit.dev/oauth/client-metadata.json",
      );
      assert.equal(authorization.searchParams.get("resource"), "https://mcp.parallel.ai/mcp?login");
      assert.equal(authorization.searchParams.get("scope"), "*");
      await browser.openExternal(url);
    },
    fetch: async (input, init) => {
      assert.equal(String(input), "https://platform.parallel.ai/getServiceKeys/token");
      tokenRequests.push(init?.body as URLSearchParams);
      return json({
        access_token: "private-access-token",
        refresh_token: "private-refresh-token",
        expires_in: 600,
      });
    },
  });
  const first = extension.actions.authorize(f.action);
  assert.equal(extension.actions.authorize(f.action), first);
  assert.deepEqual(await first, { connected: true });
  assert.equal((await browser.responses[0]).status, 200);

  assert.deepEqual(JSON.parse(f.secrets.get(PARALLEL_CREDENTIAL_SLOT)!), {
    accessToken: "private-access-token",
    refreshToken: "private-refresh-token",
    accessTokenExpiresAt: NOW + 600_000,
    refreshLeadMs: 120_000,
  });
  assert.deepEqual(
    f.states.map((state) => state.phase),
    ["loading", "waiting"],
  );
  assert.equal(tokenRequests[0]?.get("resource"), "https://mcp.parallel.ai/mcp?login");
  const verifier = tokenRequests[0]?.get("code_verifier");
  assert.ok(verifier);
  assert.equal(tokenRequests[0]?.get("code"), "private-code");
  const pageState = JSON.stringify(f.states);
  for (const secret of [
    verifier,
    "private-code",
    "private-access-token",
    "private-refresh-token",
  ]) {
    assert.ok(!pageState.includes(secret));
  }
});

test("a denied browser authorization stays visible and stores nothing", async () => {
  const f = fixture();
  const browser = browserReturning(
    (state) => `state=${state}&iss=${encodedIssuer}&error=access_denied`,
  );
  const extension = createParallelExtension(f.context, {
    openExternal: browser.openExternal,
    fetch: async () => assert.fail("a denied authorization must not request tokens"),
  });
  const action = extension.actions.authorize(f.action);
  await until(() => f.states.at(-1)?.phase === "error");
  assert.equal((await browser.responses[0]).status, 400);
  assert.deepEqual(f.states.at(-1), {
    phase: "error",
    message: "Parallel authorization was denied.",
  });
  f.result.resolve({ dismissed: true });
  assert.deepEqual(await action, { connected: false });
  assert.equal(f.secrets.size, 0);
});

test.each(["", "&iss=https%3A%2F%2Fexample.test", `&iss=${encodedIssuer}&iss=${encodedIssuer}`])(
  "rejects missing, mismatched or duplicate issuer (%s)",
  async (issuer) => {
    const f = fixture();
    const browser = browserReturning((state) => `state=${state}${issuer}&code=private-code`);
    const extension = createParallelExtension(f.context, {
      openExternal: browser.openExternal,
      fetch: async () => assert.fail("an issuer mismatch must not request tokens"),
    });
    const action = extension.actions.authorize(f.action);
    await until(() => f.states.at(-1)?.phase === "error");
    assert.equal((await browser.responses[0]).status, 400);
    assert.deepEqual(f.states.at(-1), {
      phase: "error",
      message: "Parallel authorization returned an unexpected issuer.",
    });
    f.result.resolve({ dismissed: true });
    assert.deepEqual(await action, { connected: false });
    assert.equal(f.secrets.size, 0);
  },
);

test("cancelling the view releases the loopback listener", async () => {
  const f = fixture();
  let authorizationUrl: string | undefined;
  const extension = createParallelExtension(f.context, {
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

test("an abandoned browser authorization times out instead of holding the port", async () => {
  const f = fixture();
  const extension = createParallelExtension(f.context, {
    authorizationTimeoutMs: 50,
    openExternal: async () => {},
    fetch: async () => assert.fail("a timed-out authorization must not request tokens"),
  });
  const action = extension.actions.authorize(f.action);
  await until(() => f.states.at(-1)?.phase === "error");
  assert.deepEqual(f.states.at(-1), {
    phase: "error",
    message: "Parallel authorization timed out. Try again.",
  });
  f.result.resolve({ dismissed: true });
  assert.deepEqual(await action, { connected: false });
});

test("disconnect removes the credential first and revokes the refresh token", async () => {
  const f = fixture();
  f.secrets.set(
    PARALLEL_CREDENTIAL_SLOT,
    JSON.stringify({
      accessToken: "stored-access",
      refreshToken: "stored-refresh",
      accessTokenExpiresAt: NOW + 600_000,
      refreshLeadMs: 120_000,
    }),
  );
  const revoked: Array<[string, boolean]> = [];
  const extension = createParallelExtension(f.context, {
    now: () => NOW,
    fetch: async (input, init) => {
      assert.equal(String(input), "https://platform.parallel.ai/getServiceKeys/token/revoke");
      const body = init?.body as URLSearchParams;
      revoked.push([body.toString(), f.secrets.size === 0]);
      return new Response(null, { status: 503 });
    },
  });
  const action = extension.actions.authorize(f.action);
  await f.opened.promise;
  assert.deepEqual(f.states, [{ phase: "connected" }]);
  f.result.resolve({ disconnect: true });
  assert.deepEqual(await action, { connected: false });
  assert.equal(f.secrets.size, 0);
  assert.deepEqual(revoked, [["refresh_token=stored-refresh", true]]);
  assert.deepEqual(f.logs, [
    "Parallel refresh_token revocation failed; the local credential was removed.",
  ]);
});

test("corrupt credentials still open management so the user can disconnect", async () => {
  const f = fixture();
  f.secrets.set(PARALLEL_CREDENTIAL_SLOT, "not json");
  const extension = createParallelExtension(f.context, {
    fetch: async () => assert.fail("unreadable credentials cannot be revoked"),
  });
  const action = extension.actions.authorize(f.action);
  await f.opened.promise;
  assert.deepEqual(f.states, [
    {
      phase: "error",
      message: "Stored Parallel authorization is invalid. Disconnect and authorize again.",
      canDisconnect: true,
    },
  ]);
  f.result.resolve({ disconnect: true });
  assert.deepEqual(await action, { connected: false });
  assert.equal(f.secrets.size, 0);
});

test("non-401 refresh failure on an expired token strips accessToken and opens disconnect", async () => {
  const f = fixture();
  f.secrets.set(
    PARALLEL_CREDENTIAL_SLOT,
    JSON.stringify({
      accessToken: "expired-access",
      refreshToken: "stored-refresh",
      accessTokenExpiresAt: NOW - 1_000,
      refreshLeadMs: 120_000,
    }),
  );
  const revoked: string[] = [];
  const extension = createParallelExtension(f.context, {
    now: () => NOW,
    fetch: async (input, init) => {
      if (String(input).endsWith("/token")) {
        return json({}, 503);
      }
      assert.equal(String(input), "https://platform.parallel.ai/getServiceKeys/token/revoke");
      const body = init?.body as URLSearchParams;
      revoked.push(body.get("refresh_token") ?? "");
      return new Response(null, { status: 200 });
    },
  });
  const action = extension.actions.authorize(f.action);
  await f.opened.promise;
  assert.deepEqual(f.states, [
    {
      phase: "error",
      message: "Parallel is temporarily unavailable. Try again.",
      canDisconnect: true,
    },
  ]);
  // Before disconnecting, the expired accessToken is already stripped for keyless fallback
  // while refreshToken remains stored.
  assert.deepEqual(JSON.parse(f.secrets.get(PARALLEL_CREDENTIAL_SLOT)!), {
    refreshToken: "stored-refresh",
    accessTokenExpiresAt: NOW - 1_000,
    refreshLeadMs: 120_000,
  });
  f.result.resolve({ disconnect: true });
  assert.deepEqual(await action, { connected: false });
  assert.equal(f.secrets.size, 0);
  assert.deepEqual(revoked, ["stored-refresh"]);
});
