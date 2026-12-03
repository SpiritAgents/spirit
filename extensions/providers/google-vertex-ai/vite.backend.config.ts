import { builtinModules } from "node:module";
import { defineConfig } from "vite";

export default defineConfig({
  build: {
    target: "node24",
    outDir: "dist/extension",
    emptyOutDir: true,
    minify: true,
    lib: { entry: "src/extension.ts", formats: ["es"], fileName: () => "index.mjs" },
    rolldownOptions: { external: [/^node:/, ...builtinModules] },
  },
});
