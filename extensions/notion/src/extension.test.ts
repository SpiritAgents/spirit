import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "vitest";

import { NOTION_OAUTH_CONFIG } from "./oauth-config.js";

test("MCP transport and authorization agree on the OAuth resource and credential slot", async () => {
  const mcp = JSON.parse(await readFile(new URL("../mcp.json", import.meta.url), "utf8"));
  const { manifest } = JSON.parse(
    await readFile(new URL("../spirit-extension.json", import.meta.url), "utf8"),
  );
  const { resource, credentialSlot, issPolicy } = NOTION_OAUTH_CONFIG;
  const { transport } = mcp.servers.notion;
  assert.equal(issPolicy, "required");
  assert.equal(new URL(transport.url).href, resource);
  assert.deepEqual(manifest.secretSlots, [credentialSlot]);
  assert.deepEqual(manifest.contributes.authorizations[0].secretSlots, [credentialSlot]);
  assert.equal(
    transport.headers.Authorization,
    `Bearer \${extension-secret:${credentialSlot}:accessToken}`,
  );
});
