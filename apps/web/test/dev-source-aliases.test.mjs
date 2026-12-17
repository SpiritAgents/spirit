import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { test, vi } from "vitest";
import { VALID_LANGUAGES } from "@spiritagent/i18n/ui-locale";

import { i18nHotReload, localeFromSourceFile, workspaceSourceAliases } from "../vite.config.ts";

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(webRoot, "..", "..");
const aliases = workspaceSourceAliases();

function resolveSource(importee) {
  const clean = importee.replace(/\?.*$/u, "");
  for (const alias of aliases) {
    if (alias.find.test(clean)) return clean.replace(alias.find, alias.replacement);
  }
  return undefined;
}

function sourceExists(resolved) {
  return [
    resolved,
    `${resolved}.ts`,
    `${resolved}.tsx`,
    `${resolved}.css`,
    `${resolved}.json`,
    path.join(resolved, "index.ts"),
    path.join(resolved, "index.tsx"),
  ].some((candidate) => candidate && fs.existsSync(candidate));
}

function collectSourceFiles(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const filePath = path.join(directory, entry.name);
    if (entry.isDirectory()) return collectSourceFiles(filePath);
    return /\.(?:ts|tsx)$/u.test(entry.name) ? [filePath] : [];
  });
}

test("wildcard package exports resolve shared rendering modules to source", () => {
  for (const subpath of [
    "rendering/unified-diff-code-view",
    "rendering/spirit-streamdown-markdown",
  ]) {
    const resolved = resolveSource(`@spiritagent/ui/${subpath}`);
    assert.equal(resolved, path.join(repoRoot, "packages", "ui", "src", subpath));
    assert.ok(sourceExists(resolved));
  }
});

test("built-in extension aliases resolve from the extensions root", () => {
  const resolved = resolveSource("@spiritagent/github/types");
  assert.equal(resolved, path.join(repoRoot, "extensions", "github", "src", "types"));
  assert.ok(sourceExists(resolved));
});

test("renderer workspace imports stay on source HMR or explicit static packages", () => {
  const importPattern =
    /\b(?:import|export)\s+(?:type\s+)?(?:[\w*{}\s,]+\s+from\s+)?["'](@spiritagent\/[^"']+)["']/gu;
  const imports = new Set();
  for (const filePath of collectSourceFiles(path.join(webRoot, "src"))) {
    const content = fs.readFileSync(filePath, "utf8");
    for (const match of content.matchAll(importPattern)) imports.add(match[1]);
  }

  assert.ok(imports.size > 50);
  for (const importee of imports) {
    if (
      importee === "@spiritagent/product" ||
      importee === "@spiritagent/brand" ||
      importee.startsWith("@spiritagent/brand/")
    ) {
      continue;
    }
    const resolved = resolveSource(importee);
    assert.ok(resolved, `${importee} must have a development source alias`);
    assert.ok(sourceExists(resolved), `${importee} must resolve to an existing source file`);
  }
});

test("lazy locales accept the JavaScript modules served by Vite for JSON imports", async () => {
  const server = await createServer({
    root: webRoot,
    configFile: false,
    server: { middlewareMode: true, watch: null, ws: false },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    const source = resolveSource("@spiritagent/i18n/resources");
    const { code } = await server.transformRequest(`/@fs/${source}.ts`);
    // Native ESM enforces the MIME type of data URLs just as Chromium does for HTTP.
    const script = code.replaceAll(
      /"[^"]*\/locales\/([^"]+)\.json\?import"/gu,
      (_, locale) => `"data:text/javascript,export default {locale:'${locale}'}"`,
    );
    vi.stubGlobal("document", {});
    const { loadLocaleResource } = await import(
      `data:text/javascript;base64,${Buffer.from(script).toString("base64")}`
    );
    for (const locale of VALID_LANGUAGES) {
      assert.equal((await loadLocaleResource(locale)).locale, locale);
    }
  } finally {
    vi.unstubAllGlobals();
    await server.close();
  }
});

test("locale JSON uses a custom HMR event instead of a module reload", () => {
  const file = path.join(repoRoot, "packages", "i18n", "src", "locales", "en-US.json");
  assert.equal(localeFromSourceFile(file), "en-US");
  assert.equal(
    localeFromSourceFile(path.join(repoRoot, "packages", "i18n", "src", "resources.ts")),
    undefined,
  );

  const messages = [];
  const plugin = i18nHotReload();
  const result = plugin.handleHotUpdate({
    file,
    server: { ws: { send: (message) => messages.push(message) } },
  });
  assert.deepEqual(result, []);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].type, "custom");
  assert.equal(messages[0].event, "spirit:i18n-locale");
  assert.equal(messages[0].data.locale, "en-US");
  assert.equal(typeof messages[0].data.translation, "object");
});
