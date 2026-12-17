import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  test: {
    environment: "node",
    server: {
      deps: {
        // Inline only browser/UI packages that ship CSS/JSX/React entry points or need Vite resolution;
        // Node-native workspace packages load directly from compiled dist/ without per-worker re-transform.
        inline: [/^@spiritagent\/(?:ui|icons|brand|i18n)/],
      },
    },
    // Redirect the Spirit data dir into per-test-file temp dirs (swept by the
    // global teardown) so tests can never touch the developer's real ~/.spirit.
    globalSetup: ["test/global-setup-data-dir.mjs"],
    setupFiles: ["test/setup-isolated-data-dir.mjs"],
    include: ["test/**/*.test.mjs", "test/**/*.test.ts", "test/**/*.test.tsx"],
    exclude: ["dist-electron/**", "dist/**", "node_modules/**"],
    testTimeout: 30000,
    env: {
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "commit.gpgsign",
      GIT_CONFIG_VALUE_0: "false",
    },
  },
});
