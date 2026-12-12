import assert from "node:assert/strict";
import { test } from "vitest";

// Keep ./snapshot.js before ./index.js so ESM evaluates snapshot independently of the barrel.
import * as snapshot from "./snapshot.js";
import * as index from "./index.js";

test("snapshot module loads cleanly before barrel index and builds disabled snapshots", async () => {
  const defaultSnapshot = snapshot.defaultDesktopLspSnapshot();
  assert.equal(defaultSnapshot.userEnabled, true);
  assert.equal(defaultSnapshot.active, false);
  assert.deepEqual(
    defaultSnapshot.providers.map((provider) => provider.id),
    index.LSP_PROVIDERS.map((provider) => provider.id),
  );
  assert.equal(snapshot.defaultDesktopLspSnapshot, index.defaultDesktopLspSnapshot);

  const disabledSnapshot = await snapshot.buildDesktopLspSnapshot({
    agents: { lsp: { enabled: false } },
  });
  assert.equal(disabledSnapshot.userEnabled, false);
  assert.equal(disabledSnapshot.active, false);
  assert.ok(disabledSnapshot.providers.every((provider) => provider.status === "disabled"));
});
