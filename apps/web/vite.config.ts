import fs from "node:fs";
import path from "node:path";

import tailwindcss from "@tailwindcss/vite";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { product, PRODUCT_BUILD_ID } from "@spiritagent/product";

export function renderProductHtml(html: string): string {
  const name = product.name
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  return html
    .replaceAll("{{product.name}}", () => name)
    .replaceAll("{{productBuildId}}", () => PRODUCT_BUILD_ID);
}

const webRoot = import.meta.dirname;

export function localeFromSourceFile(file: string): string | undefined {
  const localesRoot = path.resolve(webRoot, "../../packages/i18n/src/locales");
  const relative = path.relative(localesRoot, file);
  if (relative.startsWith("..") || path.isAbsolute(relative)) return undefined;
  if (!/^[^/\\]+\.json$/u.test(relative)) return undefined;
  return path.basename(relative, ".json");
}

/**
 * Strip legacy .woff and .ttf KaTeX @font-face fallbacks so Vite emits only .woff2
 * (universal in Electron/Chromium and modern browsers), saving ~816 KB and 40 asset files.
 */
export function katexWoff2Only(): Plugin {
  return {
    name: "spirit-katex-woff2-only",
    enforce: "pre",
    transform(code, id) {
      if (!/[\\/]katex[\\/].*\.css(?:\?.*)?$/u.test(id)) {
        return null;
      }
      return {
        code: code.replace(
          /,url\([^)]+\.woff\)\s*format\(["']woff["']\),url\([^)]+\.ttf\)\s*format\(["']truetype["']\)/gu,
          "",
        ),
        map: null,
      };
    },
  };
}

/** Locale edits update i18next in place instead of reloading React or Electron. */
export function i18nHotReload(): Plugin {
  return {
    name: "spirit-i18n-hot-reload",
    handleHotUpdate({ file, server }) {
      const locale = localeFromSourceFile(file);
      if (!locale) return undefined;
      const translation = JSON.parse(fs.readFileSync(file, "utf8"));
      server.ws.send({
        type: "custom",
        event: "spirit:i18n-locale",
        data: { locale, translation },
      });
      return [];
    },
  };
}

/**
 * Dev-only: resolve renderer-consumed workspace packages to their TypeScript
 * sources so edits hot-reload without a manual dist build. The alias table is
 * derived from each package's exports map
 * (dist/X.js -> src/X), which also covers subpaths whose file layout differs
 * from the subpath name. Production builds keep resolving to dist.
 */
export function workspaceSourceAliases() {
  const aliases: { find: RegExp; replacement: string }[] = [];
  for (const pkgName of [
    "ui",
    "icons",
    "api",
    "i18n",
    "agent-core",
    "instructions",
    "sessions",
    "tools",
    "tasks",
    "workspace",
    "permissions",
    "process",
    "automations",
    "mcp",
    "github",
    "code-completion",
    "extensions",
    "remote-control",
  ]) {
    const workspaceDir = pkgName === "github" ? "extensions" : "packages";
    const pkgRoot = path.resolve(webRoot, "../..", workspaceDir, pkgName);
    const pkgJson = JSON.parse(fs.readFileSync(path.join(pkgRoot, "package.json"), "utf8"));
    for (const [subpath, target] of Object.entries(pkgJson.exports ?? {})) {
      const file = typeof target === "string" ? target : (target as { default?: string }).default;
      if (typeof file !== "string") {
        continue;
      }
      let srcFile: string | undefined;
      if (file.startsWith("./dist/")) {
        // Drop the .js extension and let Vite resolve .ts/.tsx.
        srcFile = file.slice("./dist/".length).replace(/\.js$/, "");
      } else if (file.startsWith("./src/")) {
        srcFile = file.slice("./src/".length);
      }
      if (!srcFile) {
        continue;
      }
      const importPath =
        subpath === "." ? `@spiritagent/${pkgName}` : `@spiritagent/${pkgName}/${subpath.slice(2)}`;
      const find = new RegExp(
        `^${importPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replaceAll("\\*", "(.+)")}$`,
      );
      aliases.push({
        find,
        replacement: path.join(pkgRoot, "src", srcFile).replaceAll("*", "$1"),
      });
    }
  }
  return aliases;
}

export default defineConfig(({ command }) => ({
  base: "./",
  plugins: [
    { name: "product-html", transformIndexHtml: renderProductHtml },
    katexWoff2Only(),
    i18nHotReload(),
    react(),
    tailwindcss(),
  ],
  resolve: {
    alias: [
      ...(command === "serve" ? workspaceSourceAliases() : []),
      { find: "@", replacement: path.resolve(webRoot, "./src") },
    ],
  },
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: "vendor-react",
              test: /[\\/]node_modules[\\/](?:react|react-dom|scheduler)[\\/]/,
              priority: 30,
            },
            {
              name: "vendor-lexical",
              test: /[\\/]node_modules[\\/](?:lexical|@lexical)[\\/]/,
              priority: 25,
            },
            {
              name: "vendor-markdown",
              test: /[\\/]node_modules[\\/](?:streamdown|@streamdown[\\/]math|katex|remark-|rehype-|unified|micromark|mdast-|hast-|unist-)/,
              priority: 20,
            },
            {
              name: "vendor-radix",
              test: /[\\/]node_modules[\\/](?:radix-ui|@radix-ui|@floating-ui|cmdk)[\\/]/,
              priority: 15,
            },
            {
              name: "vendor-i18n",
              test: /[\\/]node_modules[\\/](?:i18next|react-i18next)[\\/]/,
              priority: 15,
            },
            {
              name: "vendor-mcp",
              test: /[\\/]node_modules[\\/](?:@modelcontextprotocol|zod)[\\/]/,
              priority: 15,
            },
            {
              name: "vendor-shiki-core",
              test: /[\\/]node_modules[\\/](?:shiki|@shikijs[\\/](?:core|engine-javascript|vscode-textmate|primitive|types))[\\/]/,
              priority: 15,
            },
            {
              name: "vendor-mermaid",
              test: /[\\/]node_modules[\\/](?:mermaid|@mermaid-js|@streamdown[\\/]mermaid|cytoscape|dagre|elkjs|khroma|d3-|chevrotain|langium|marked|dompurify)/,
              priority: 18,
            },
            {
              name: "monaco-basic-languages",
              test: /[\\/]node_modules[\\/]monaco-editor[\\/]esm[\\/]vs[\\/]basic-languages[\\/]/,
              priority: 16,
            },
          ],
        },
      },
    },
  },
  server: {
    host: "127.0.0.1",
    port: 1420,
    hmr: process.env.VITE_HMR !== "0",
    proxy: {
      "/api": {
        target: "http://127.0.0.1:7788",
        changeOrigin: true,
      },
    },
  },
}));
