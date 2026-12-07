import assert from "node:assert/strict";
import { test } from "vitest";

import { buildDesktopLspSnapshot } from "../../../../packages/sessions/dist/host/lsp-snapshot.js";

test("buildDesktopLspSnapshot marks providers disabled when user turns off LSP", async () => {
  const snapshot = await buildDesktopLspSnapshot({
    agents: { lsp: { enabled: false } },
  });

  assert.equal(snapshot.userEnabled, false);
  assert.equal(snapshot.active, false);
  assert.ok(snapshot.providers.length > 0);
  assert.ok(snapshot.providers.every((provider) => provider.status === "disabled"));
});
