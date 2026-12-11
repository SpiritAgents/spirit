import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
    // Integration tests run real Spirit Server daemons and poll with 10s timeouts.
    testTimeout: 15000,
  },
});
