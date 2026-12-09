import assert from "node:assert/strict";
import { test } from "vitest";
import type {
  SpiritDesktopActionContext,
  SpiritExtensionContext,
} from "@spiritagent/extension-toolkit/desktop-ui";

import { LINEAR_CREDENTIAL_SLOT } from "./credentials.js";
import { createLinearExtension, type LinearAuthorizationState } from "./extension.js";
import { LINEAR_OAUTH_ISSUER } from "./oauth-config.js";

const NOW = 1_800_000_000_000;
const encodedIssuer = encodeURIComponent(LINEAR_OAUTH_ISSUER);

function fixture() {
  const secrets = new Map<string, string>();
  const controller = new AbortController();
  let resolveResult!: (value: unknown) => void;
  const result = new Promise<unknown>((resolve) => {
    resolveResult = resolve;
  });
  const states: LinearAuthorizationState[] = [];
  const context: SpiritExtensionContext = {
    extension: {
      id: "built-in/linear",
      name: "Linear",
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
          states.push(params as LinearAuthorizationState);
          return {
            requestId: "view",
            result,
            update(next: unknown) {
              states.push(next as LinearAuthorizationState);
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

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

test("authorizes via Linear OAuth endpoints, verifies RFC 9207 iss, and stores the credential", async () => {
  const f = fixture();
  const tokenRequests: URLSearchParams[] = [];
  const callbackResponses: Promise<Response>[] = [];
  let authorizationUrl: URL | undefined;

  const extension = createLinearExtension(f.context, {
    now: () => NOW,
    openExternal: async (url) => {
      authorizationUrl = new URL(url);
      const redirect = authorizationUrl.searchParams.get("redirect_uri")!;
      const state = authorizationUrl.searchParams.get("state")!;
      callbackResponses.push(
        fetch(`${redirect}?state=${state}&iss=${encodedIssuer}&code=private-code`),
      );
    },
    fetch: async (input, init) => {
      assert.equal(String(input), "https://mcp.linear.app/token");
      tokenRequests.push(init?.body as URLSearchParams);
      return json({
        access_token: "private-access-token",
        refresh_token: "private-refresh-token",
        expires_in: 3600,
      });
    },
  });

  assert.deepEqual(await extension.actions.authorize(f.action), { connected: true });
  assert.equal((await callbackResponses[0]).status, 200);
  assert.equal(
    authorizationUrl ? authorizationUrl.origin + authorizationUrl.pathname : undefined,
    "https://mcp.linear.app/authorize",
  );
  assert.equal(
    authorizationUrl?.searchParams.get("client_id"),
    "https://spirit.dev/oauth/client-metadata.json",
  );
  assert.equal(authorizationUrl?.searchParams.get("scope"), "read write");
  assert.equal(authorizationUrl?.searchParams.get("resource"), "https://mcp.linear.app/mcp");
  assert.equal(authorizationUrl?.searchParams.get("code_challenge_method"), "S256");

  assert.deepEqual(JSON.parse(f.secrets.get(LINEAR_CREDENTIAL_SLOT)!), {
    accessToken: "private-access-token",
    refreshToken: "private-refresh-token",
    accessTokenExpiresAt: NOW + 3_600_000,
  });
  const verifier = tokenRequests[0]?.get("code_verifier");
  assert.ok(verifier);
  assert.equal(tokenRequests[0]?.get("code"), "private-code");
  assert.equal(tokenRequests[0]?.get("resource"), "https://mcp.linear.app/mcp");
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
