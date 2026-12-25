import assert from "node:assert/strict";
import { describe, it } from "vitest";

import {
  createEmptySessionBundle,
  deferRuntimeRefreshWhileBusy,
  mergeDeferredRuntimeRefresh,
  resetDraftBundle,
} from "./session-bundle.js";

describe("deferred runtime refresh coalescing", () => {
  it("distinguishes ordinary deferred refreshes from daemon config rebind requests", () => {
    assert.deepEqual(mergeDeferredRuntimeRefresh(undefined), {
      kind: "full",
      refreshDaemonConfig: false,
    });
    assert.deepEqual(
      mergeDeferredRuntimeRefresh(undefined, { kind: "full", refreshDaemonConfig: true }),
      {
        kind: "full",
        refreshDaemonConfig: true,
      },
    );
    assert.deepEqual(mergeDeferredRuntimeRefresh(undefined, { kind: "inference-preference" }), {
      kind: "inference-preference",
      refreshDaemonConfig: true,
    });
  });

  it("preserves refreshDaemonConfig and full scope across consecutive coalesced edits", () => {
    const bundle = createEmptySessionBundle("/workspace/demo");
    const preferenceModel = { providerId: "studio", name: "chat" };

    deferRuntimeRefreshWhileBusy(bundle, { kind: "full", refreshDaemonConfig: true });
    deferRuntimeRefreshWhileBusy(bundle);
    assert.deepEqual(bundle.deferredRuntimeRefreshWhileBusy, {
      kind: "full",
      refreshDaemonConfig: true,
    });

    deferRuntimeRefreshWhileBusy(bundle, { kind: "inference-preference", preferenceModel });
    assert.deepEqual(bundle.deferredRuntimeRefreshWhileBusy, {
      kind: "full",
      refreshDaemonConfig: true,
      preferenceModel,
    });

    const bundleReverse = createEmptySessionBundle("/workspace/demo");
    deferRuntimeRefreshWhileBusy(bundleReverse, { kind: "inference-preference", preferenceModel });
    deferRuntimeRefreshWhileBusy(bundleReverse);
    assert.deepEqual(bundleReverse.deferredRuntimeRefreshWhileBusy, {
      kind: "full",
      refreshDaemonConfig: true,
      preferenceModel,
    });

    resetDraftBundle(bundle);
    assert.equal(bundle.deferredRuntimeRefreshWhileBusy, undefined);
  });
});
