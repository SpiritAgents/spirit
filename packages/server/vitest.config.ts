import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
    // Load installed built-ins, including fixture providers, as native Node modules.
    // Otherwise each fixture path gets a separate transform and disk cache entry.
    server: { deps: { external: [/\/extensions\/built-in\/.*\.mjs(?:\?|$)/u] } },
    // daemon-lifecycle tests spawn real child processes and use real timers.
    testTimeout: 15000,
  },
});
