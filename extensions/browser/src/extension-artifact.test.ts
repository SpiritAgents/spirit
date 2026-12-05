import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "vitest";
import { VALID_LANGUAGES } from "@spiritagent/i18n";

test("the built browser extension backend is self-contained and exports activate", async () => {
  const root = path.resolve(import.meta.dirname, "../dist/extension");
  const main = await readFile(path.join(root, "index.mjs"), "utf8");
  assert.doesNotMatch(main, /from\s*["']@spiritagent\//);
  assert.doesNotMatch(main, /from\s*["']electron["']/);
  const module = await import(pathToFileURL(path.join(root, "index.mjs")).href);
  assert.equal(typeof module.activate, "function");
  const manifest = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
  assert.equal(manifest.name, "browser");
  assert.equal(manifest.version, "1.0.0");
  for (const file of ["README.md", "LICENSE", "icon.svg", "icons/browser.svg"]) {
    assert.ok((await stat(path.join(root, file))).size > 0, file);
  }
});

test("the built browser extension ships all 10 locales, padded globe icon, and wildcard link handler", async () => {
  const root = path.resolve(import.meta.dirname, "../dist/extension");
  const dump = JSON.parse(await readFile(path.join(root, ".spirit/extension.json"), "utf8"));
  assert.deepEqual(Object.keys(dump.messages).sort(), [...VALID_LANGUAGES].sort());
  assert.equal(dump.category, "productivity");
  assert.equal(dump.messages["en-US"].metadata.displayName, "Browser");
  assert.equal(dump.messages["en-US"].metadata.description, "Browse the web.");
  assert.equal(dump.messages["zh-Hans-CN"].metadata.displayName, "浏览器");
  assert.equal(dump.messages["zh-Hans-CN"].metadata.description, "浏览网页。");
  assert.deepEqual(dump.manifest.contributes.ui.linkHandlers, [
    { id: "web-url", origins: ["http://*", "https://*"], tab: "browser" },
  ]);
  const icon = await readFile(path.join(root, "icon.svg"), "utf8");
  assert.match(icon, /viewBox="0 0 100 100"/);
  assert.match(icon, /translate\(15 15\)/);
  assert.match(icon, /M12 2A4\.5 10 0 0 1 12 22A4\.5 10 0 0 1 12 2Z/);
  const tabIcon = await readFile(path.join(root, "icons/browser.svg"), "utf8");
  assert.match(tabIcon, /stroke-width="1\.75"/);
});

test("the browser UI page ships its own bundled JS and CSS assets", async () => {
  const root = path.resolve(import.meta.dirname, "../dist/extension/ui");
  const html = await readFile(path.join(root, "browser.html"), "utf8");
  assert.match(html, /\.\/assets\/.+\.js/);
  assert.match(html, /\.\/assets\/.+\.css/);
  assert.doesNotMatch(html, /importmap|srcdoc|node_modules/);
  const styles = [...html.matchAll(/href="(\.\/assets\/[^"]+\.css)"/g)];
  assert.ok(styles.length > 0);
  const css = (
    await Promise.all(styles.map((match) => readFile(path.join(root, match[1]!), "utf8")))
  ).join("\n");
  assert.match(css, /html:not\(\.spirit-clickable-pointer\)/);
  assert.match(css, /user-select:\s*none/);
});
