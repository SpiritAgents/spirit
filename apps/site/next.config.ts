import { createMDX } from "fumadocs-mdx/next";
import type { NextConfig } from "next";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const productPackage = JSON.parse(
  readFileSync(new URL("../../packages/product/package.json", import.meta.url), "utf8"),
) as { version: string };

const nextConfig: NextConfig = {
  reactStrictMode: true,
  env: {
    NEXT_PUBLIC_SPIRIT_VERSION: productPackage.version,
  },
  turbopack: { root: fileURLToPath(new URL("../..", import.meta.url)) },
  outputFileTracingRoot: fileURLToPath(new URL("../..", import.meta.url)),
  outputFileTracingIncludes: {
    "/og/\\[\\.\\.\\.slug\\]": [
      "../../node_modules/@fontsource/*/400.css",
      "../../node_modules/@fontsource/*/files/*-400-normal.woff",
      "../../packages/brand/assets/logo-dark.svg",
    ],
  },
  transpilePackages: ["@spiritagent/ui", "@spiritagent/icons"],
  experimental: {
    optimizePackageImports: ["@spiritagent/icons", "@spiritagent/ui"],
  },
  async rewrites() {
    return [
      {
        source: "/:locale/docs.md",
        destination: "/llms.mdx/:locale/docs",
      },
      {
        source: "/:locale/docs/:path*.md",
        destination: "/llms.mdx/:locale/docs/:path*",
      },
    ];
  },
  async headers() {
    return [
      {
        source: "/install",
        headers: [
          { key: "Content-Type", value: "text/plain; charset=utf-8" },
          { key: "Cache-Control", value: "public, max-age=300" },
        ],
      },
      {
        source: "/install.ps1",
        headers: [
          { key: "Content-Type", value: "text/plain; charset=utf-8" },
          { key: "Cache-Control", value: "public, max-age=300" },
        ],
      },
      {
        source: "/oauth/client-metadata.json",
        headers: [
          { key: "Content-Type", value: "application/json" },
          { key: "Cache-Control", value: "public, max-age=300" },
        ],
      },
      {
        source: "/:locale/index.md",
        headers: [{ key: "Content-Type", value: "text/markdown; charset=utf-8" }],
      },
      {
        source: "/:locale/download/index.md",
        headers: [{ key: "Content-Type", value: "text/markdown; charset=utf-8" }],
      },
    ];
  },
};

const withMDX = createMDX();

export default withMDX(nextConfig);
