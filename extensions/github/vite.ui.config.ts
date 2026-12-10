import { isBuiltin } from "node:module";
import path from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
const root = import.meta.dirname;
const GITHUB_UI_SHIKI_LANGS = new Set([
  "css",
  "diff",
  "go",
  "html",
  "javascript",
  "json",
  "jsonc",
  "jsx",
  "markdown",
  "python",
  "rust",
  "shellscript",
  "sql",
  "toml",
  "tsx",
  "typescript",
  "yaml",
]);

export default defineConfig({
  root: path.join(root, "src/ui"),
  base: "./",
  plugins: [
    {
      name: "github-browser-boundary",
      enforce: "pre",
      resolveId(source, importer) {
        if (isBuiltin(source) || source === "electron")
          this.error(`Backend module ${source} reached the GitHub UI through ${importer}`);
        // PR markdown renders mermaid blocks as syntax-highlighted code (enableMermaid={false});
        // stub @streamdown/mermaid so Vite skips emitting 4+ MB of unused Mermaid/Cytoscape diagrams.
        if (source === "@streamdown/mermaid") {
          return "\0github-empty-mermaid";
        }
        if (source === "@streamdown/math") {
          return "\0github-empty-math";
        }
        // Keep the core PR code languages in the GitHub UI bundle and fall back to plain text
        // for heavier rarely-used grammars.
        if (source.startsWith("@shikijs/langs/")) {
          const lang = source.slice("@shikijs/langs/".length);
          if (!GITHUB_UI_SHIKI_LANGS.has(lang)) {
            return "\0github-empty-shiki-lang";
          }
        }
        return null;
      },
      load(id) {
        if (id === "\0github-empty-mermaid") {
          return "export function createMermaidPlugin() { throw new Error('Mermaid is disabled in GitHub UI'); }\n";
        }
        if (id === "\0github-empty-math") {
          return "export const math = undefined;\n";
        }
        if (id === "\0github-empty-shiki-lang") {
          return "export default [];\n";
        }
        return null;
      },
    },
    react(),
    tailwindcss(),
  ],
  build: {
    outDir: path.join(root, "dist/extension/ui"),
    emptyOutDir: true,
    target: "es2022",
    rolldownOptions: {
      input: {
        authorize: path.join(root, "src/ui/authorize.html"),
        pullRequests: path.join(root, "src/ui/pull-requests.html"),
      },
    },
  },
});
