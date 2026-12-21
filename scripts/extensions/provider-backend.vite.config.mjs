import { builtinModules } from "node:module";
import path from "node:path";
import { defineConfig } from "vite";
import { createSharedRuntimePlugin } from "./provider-runtime-entries.mjs";

const providerRoot = process.cwd();

export default defineConfig({
  root: providerRoot,
  plugins: [createSharedRuntimePlugin()],
  build: {
    target: "node24",
    outDir: path.join(providerRoot, "dist/extension"),
    emptyOutDir: true,
    minify: true,
    lib: {
      entry: path.join(providerRoot, "src/extension.ts"),
      formats: ["es"],
      fileName: () => "index.mjs",
    },
    rolldownOptions: {
      platform: "node",
      external: [/^node:/, ...builtinModules],
    },
  },
});
