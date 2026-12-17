import assert from "node:assert/strict";
import { afterEach, test, vi } from "vitest";

import { pollGitHubDeviceToken, requestGitHubDeviceCode } from "./device-flow.js";
import { withGitHubRequest } from "./github-fetch.js";
import { GitHubOAuthError } from "./oauth.js";

const clientId = "test-client-id";
const poll = { clientId, deviceCode: "fixture-code", intervalSeconds: 1, expiresIn: 5 };

afterEach(() => {
  vi.useRealTimers();
});

test("device authorization retries a transient failure and requests the configured scopes", async () => {
  vi.useFakeTimers();
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockRejectedValueOnce(new TypeError("fetch failed"))
    .mockResolvedValueOnce(
      Response.json({
        device_code: poll.deviceCode,
        user_code: "ABCD-1234",
        verification_uri: "https://github.com/login/device",
        expires_in: 900,
        interval: 5,
      }),
    );

  const challenge = withGitHubRequest({ fetch }, () => requestGitHubDeviceCode({ clientId }));
  await vi.runAllTimersAsync();
  assert.deepEqual(await challenge, {
    deviceCode: poll.deviceCode,
    userCode: "ABCD-1234",
    verificationUri: "https://github.com/login/device",
    expiresIn: 900,
    intervalSeconds: 5,
  });
  const body = new URLSearchParams(String(fetch.mock.calls[1]?.[1]?.body));
  assert.equal(body.get("client_id"), clientId);
  assert.equal(body.get("scope"), "repo read:user");
});

test("polling waits through pending authorization and transport failures", async () => {
  vi.useFakeTimers();
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ error: "authorization_pending" }))
    .mockRejectedValueOnce(new TypeError("fetch failed"))
    .mockResolvedValueOnce(Response.json({ access_token: "fixture-token", token_type: "bearer" }));

  const token = withGitHubRequest({ fetch }, () => pollGitHubDeviceToken(poll));
  await vi.advanceTimersByTimeAsync(1_000);
  assert.equal(fetch.mock.calls.length, 2);
  await vi.advanceTimersByTimeAsync(1_000);
  assert.equal((await token).access_token, "fixture-token");
});

test("cancellation stops a pending device authorization", async () => {
  const abort = new AbortController();
  await assert.rejects(
    withGitHubRequest(
      {
        fetch: async () => {
          abort.abort();
          return Response.json({ error: "authorization_pending" });
        },
      },
      () => pollGitHubDeviceToken({ ...poll, signal: abort.signal }),
    ),
    GitHubOAuthError,
  );
});

test("device polling stops on access denial", async () => {
  const fetch = vi.fn(async () => Response.json({ error: "access_denied" }));
  await assert.rejects(
    withGitHubRequest({ fetch }, () => pollGitHubDeviceToken(poll)),
    GitHubOAuthError,
  );
  assert.equal(fetch.mock.calls.length, 1);
});
