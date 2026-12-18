import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "vitest";
import { buildOAuthMcpAuthorizationUrl } from "@spiritagent/oauth";

import { HUGGING_FACE_OAUTH_CONFIG } from "./oauth-config.js";

test("PTC remains accessible anonymously while OAuth targets the canonical Hub resource", async () => {
  const { servers } = JSON.parse(await readFile(new URL("../mcp.json", import.meta.url), "utf8"));
  const { transport } = servers["hugging-face"];
  const endpoint = new URL(transport.url);
  assert.deepEqual([...endpoint.searchParams], [["bouquet", "ptc"]]);
  const authorization = new URL(
    buildOAuthMcpAuthorizationUrl(HUGGING_FACE_OAUTH_CONFIG, {
      redirectUri: "http://127.0.0.1:45678/callback",
      state: "state",
      codeChallenge: "challenge",
    }),
  );
  assert.equal(authorization.searchParams.get("resource"), endpoint.origin + endpoint.pathname);
  assert.deepEqual(
    new Set(authorization.searchParams.get("scope")?.split(" ")),
    new Set([
      "openid",
      "profile",
      "read-mcp",
      "read-repos",
      "contribute-repos",
      "write-repos",
      "jobs",
    ]),
  );
});
