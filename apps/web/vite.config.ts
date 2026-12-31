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
    "workspace",
    "permissions",
    "process",
    "mcp",
    "github",
    "extensions",
    "extension-sdk",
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

export const webCodeSplittingGroups = [
  {
    name: "vendor-react",
    // Keep Vite's tiny preload helper alongside React so lazy vendor chunks (e.g.
    // streamdown/markdown) cannot claim it via recursive dependencies and pull
    // themselves into the eager startup preload graph.
    test: /(?:[\\/]node_modules[\\/](?:react|react-dom|scheduler)[\\/]|vite[\\/]preload-helper)/,
    priority: 30,
  },
  {
    name: "vendor-ui-sdk",
    test: /[\\/]node_modules[\\/]@ui-sdk[\\/]/,
    priority: 26,
  },
  {
    name: "vendor-lexical",
    test: /[\\/]node_modules[\\/](?:lexical|@lexical)[\\/]/,
    priority: 25,
  },
  // Consolidate shared UI primitives, style helpers (clsx/tailwind-merge/cva), and
  // icons above vendor-markdown so streamdown's dependency on clsx/tailwind-merge
  // cannot pull vendor-markdown or vendor-katex into the eager preload graph.
  {
    name: "vendor-ui",
    test: /[\\/](?:node_modules[\\/](?:clsx|tailwind-merge|class-variance-authority|lucide-react)[\\/]|packages[\\/](?:ui[\\/](?:dist|src)[\\/](?:(?!rendering[\\/])|rendering[\\/]file-picker-path(?:\.[a-z]+)?$)|icons[\\/](?:dist|src)[\\/]))/,
    minShareCount: 2,
    priority: 24,
  },
  {
    name: "vendor-katex",
    // Keep KaTeX JS and its remark/rehype adapters in one chunk while excluding
    // katex.min.css so CSS emits standalone and loads strictly via ensureKatexStylesLoaded().
    // Disable recursive dep capture so shared hast/property-information helpers do not
    // create a vendor-markdown <-> vendor-katex circular chunk dependency.
    test: /[\\/]node_modules[\\/](?:@streamdown[\\/]math|katex|remark-math|rehype-katex)[\\/](?!.*\.css(?:\?|$))/,
    includeDependenciesRecursively: false,
    priority: 22,
  },
  {
    name: "vendor-shiki-core",
    // Prioritize above vendor-markdown so shared hast-util-to-html helpers stay with
    // Shiki and lazy Shiki/diff/approval chunks never pull vendor-markdown or vendor-katex.
    test: /[\\/]node_modules[\\/](?:shiki|@shikijs[\\/](?:core|engine-javascript|vscode-textmate|primitive|types))[\\/]/,
    priority: 21,
  },
  {
    name: "vendor-markdown",
    test: /[\\/]node_modules[\\/](?:streamdown|remark-|rehype-|unified|micromark|mdast-|hast-|unist-)/,
    priority: 20,
  },
  {
    name: "vendor-mermaid",
    test: /[\\/]node_modules[\\/](?:mermaid|@mermaid-js|@streamdown[\\/]mermaid|cytoscape|dagre|elkjs|khroma|d3-|chevrotain|langium|marked|dompurify)/,
    priority: 18,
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
  // Consolidate tiny leaf shell/domain utilities shared between the entry and lazy
  // views without pulling lazy-only demos, Monaco helpers, locale JSON packs, or
  // component modules into the eager preload graph.
  {
    name: "shared-app",
    test: /[\\/](?:apps[\\/]web[\\/]src[\\/](?:lib[\\/](?:safe-storage|reduce-motion|desktop-chrome|desktop-translucency-surface|desktop-typography|desktop-shell|i18n|direction|font|appearance|ui-layout-scale|desktop-renderer-storage|desktop-error-toast)(?:\.[a-z]+)?$|adapters[\\/]electron(?:\.[a-z]+)?$)|packages[\\/](?:api|product|brand)[\\/](?:dist|src)[\\/]|packages[\\/]i18n[\\/](?:dist|src)[\\/](?!locales[\\/]))/,
    minShareCount: 2,
    priority: 5,
  },
];

export default defineConfig(({ command }) => ({
  base: "./",
  // The Web Host favicon and Windows title bar share the same theme-specific URLs.
  publicDir: product.quality === "dev" ? "public-dev" : "public",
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
          groups: webCodeSplittingGroups,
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
        // Preserve the browser host for same-origin media requests.
        changeOrigin: false,
      },
    },
  },
}));
