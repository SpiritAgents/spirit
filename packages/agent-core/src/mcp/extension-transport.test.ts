import assert from "node:assert/strict";
import { test } from "vitest";

import { McpService } from "./service.js";

test("extension servers without an attached host stay hidden instead of failing", async () => {
  let available = false;
  const listeners = new Set<(target: { extensionId: string; server: string }) => void>();
  const service = new McpService("/ws", false, {
    extraConfigs: () => ({
      servers: {
        hosted: { transport: { type: "extension", extensionId: "ext", server: "hosted" } },
      },
    }),
    extensionTransports: {
      isAvailable: () => available,
      open: () => {
        throw new Error("not attached");
      },
      onAvailabilityChange: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
  });
  try {
    await service.ensureToolingCache();
    assert.deepEqual(service.catalogSnapshot().servers, []);
    assert.equal(service.statusSnapshot().state === "error", false);
    available = true;
    assert.equal(listeners.size, 1);
  } finally {
    await service.dispose();
  }
  assert.equal(listeners.size, 0);
});
