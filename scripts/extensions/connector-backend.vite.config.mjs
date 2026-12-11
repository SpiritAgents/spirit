import { builtinModules } from "node:module";
import path from "node:path";
import { defineConfig } from "vite";

const extensionRoot = process.cwd();

export default defineConfig({
  root: extensionRoot,
  build: {
    target: "node24",
    outDir: path.join(extensionRoot, "dist/extension"),
    emptyOutDir: true,
    minify: false,
    lib: {
      entry: path.join(extensionRoot, "src/extension.ts"),
      formats: ["es"],
      fileName: () => "index.mjs",
    },
    rolldownOptions: {
      platform: "node",
      external: [/^node:/, ...builtinModules],
    },
  },
});
