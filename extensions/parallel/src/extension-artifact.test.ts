import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "vitest";

const root = path.resolve(import.meta.dirname, "../dist/extension");

test("the built extension backend has no workspace or host runtime dependency", async () => {
  const main = await readFile(path.join(root, "index.mjs"), "utf8");
  assert.doesNotMatch(main, /from\s*["']@spiritagent\//);
  assert.doesNotMatch(main, /from\s*["']electron["']|keyring/);
  const module = await import(pathToFileURL(path.join(root, "index.mjs")).href);
  assert.equal(typeof module.activate, "function");
  const manifest = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
  assert.equal(manifest.main, "index.mjs");
  for (const file of ["README.md", "LICENSE", "icon.svg", "mcp.json"])
    assert.ok((await stat(path.join(root, file))).size > 0);
});

test("the built extension contributes only the official MCP with an optional declared secret reference", async () => {
  const config = JSON.parse(await readFile(path.join(root, "mcp.json"), "utf8"));
  assert.deepEqual(config, {
    servers: {
      parallel: {
        displayName: "Parallel",
        transport: {
          type: "http",
          url: "https://mcp.parallel.ai/mcp",
          headers: {
            Authorization: "Bearer ${extension-secret?:oauthCredentials:accessToken}",
          },
        },
      },
    },
  });
  const dump = JSON.parse(await readFile(path.join(root, ".spirit/extension.json"), "utf8"));
  assert.deepEqual(dump.manifest.secretSlots, ["oauthCredentials"]);
  const [view] = dump.manifest.contributes.ui.views;
  assert.ok((await stat(path.join(root, view.path))).size > 0);
});

test("the authorization page ships its own browser assets", async () => {
  const html = await readFile(path.join(root, "ui/authorize.html"), "utf8");
  assert.match(html, /\.\/assets\/.+\.js/);
  assert.match(html, /\.\/assets\/.+\.css/);
  assert.doesNotMatch(html, /importmap|srcdoc|node_modules/);
});
