import assert from "node:assert/strict";
import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { onTestFinished, test, vi } from "vitest";
import { CHATGPT_PLAN_USAGE_SCOPE, createChatGptCredentialManager } from "../src/oauth.ts";
import { issueAccessToken } from "./preview-token.mjs";

function fixture() {
  const root = mkdtempDisposableSync(path.join(tmpdir(), "preview-oauth-"));
  onTestFinished(() => root.remove());
  const entry = { id: "fixture", provider: "chatgpt", extensionId: "built-in/chatgpt", config: {} };
  writeFileSync(
    path.join(root.path, "config.json"),
    JSON.stringify({ schemaVersion: 1, providers: [entry] }),
  );
  let raw = JSON.stringify({
    clientId: "test",
    extAgentHostId: "test",
    subject: "fixture",
    accessToken: "expired",
    refreshToken: "initial",
    scopes: [CHATGPT_PLAN_USAGE_SCOPE],
    accessTokenExpiresAt: Date.now() - 100,
    refreshTokenExpiresAt: Date.now() + 3600000,
  });
  const store = {
    getPassword: vi.fn(() => raw),
    setPassword: vi.fn((_, __, next) => {
      raw = next;
    }),
    deletePassword: vi.fn(),
  };
  const fetch = vi.fn(async () =>
    Response.json({
      access_token: "current",
      refresh_token: "rotated",
      expires_in: 3600,
    }),
  );
  const issue = (rejectedToken) =>
    issueAccessToken({ instanceId: entry.id, rejectedToken }, { dataDir: root.path, fetch, store });
  return { store, fetch, issue, dataDir: root.path };
}

test("concurrent previews and a late unauthorized response consume one refresh", async () => {
  const { issue, fetch, store } = fixture();
  const tokens = await Promise.all(Array.from({ length: 5 }, () => issue()));
  assert.deepEqual(tokens, Array(5).fill("current"));
  assert.equal(await issue("expired"), "current");
  assert.equal(fetch.mock.calls.length, 1);
  assert.equal(store.setPassword.mock.calls.length, 1);
  assert.equal(JSON.parse(store.getPassword()).refreshToken, "rotated");
});

test("a failed preview renewal cannot erase the primary login", async () => {
  const { issue, fetch, store } = fixture();
  fetch.mockResolvedValueOnce(Response.json({ error: "invalid_grant" }, { status: 400 }));
  await assert.rejects(issue());
  assert.equal(store.deletePassword.mock.calls.length, 0);
  assert.equal(store.setPassword.mock.calls.length, 0);
});

test("the primary checkout rejects unrelated slots before touching the store", async () => {
  const { dataDir, fetch, store } = fixture();
  await assert.rejects(issueAccessToken({ instanceId: "other" }, { dataDir, fetch, store }));
  assert.equal(store.getPassword.mock.calls.length, 0);
  assert.equal(fetch.mock.calls.length, 0);
});

test("delegated requests never fall through to a provider's raw credential path", async () => {
  const getAccessToken = vi.fn(async (_, rejected) => (rejected ? "new" : "first"));
  const unexpected = () => assert.fail("unexpected credential access");
  const manager = createChatGptCredentialManager({
    instanceId: "fixture",
    credentials: { getAccessToken, get: unexpected, update: unexpected },
    fetch: unexpected,
  });
  assert.equal(await manager.getAccessToken(), "first");
  assert.equal(await manager.refreshAfterUnauthorized("first"), "new");
  assert.deepEqual(getAccessToken.mock.calls, [["oauth"], ["oauth", "first"]]);
});
