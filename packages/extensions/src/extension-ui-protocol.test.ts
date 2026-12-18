import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "vitest";

import { product } from "@spiritagent/product";

import {
  assertResolvedViewFilePath,
  assertResolvedViewFilePathReal,
  buildExtensionPageCsp,
  EXTENSION_PAGE_CSP,
  extensionAssetMimeType,
  injectExtensionPageRuntime,
  parseExtensionUiUrl,
  shouldBlockExtensionTabNavigation,
  SPIRIT_EXTENSION_UI_HOST,
} from "./extension-ui-protocol.js";

test("parseExtensionUiUrl resolves page-runtime, tab, view, and tab-icon routes", () => {
  assert.equal(SPIRIT_EXTENSION_UI_HOST, "extension-ui");
  assert.deepEqual(parseExtensionUiUrl(new URL("spirit://extension-ui/page-runtime.js")), {
    kind: "page-runtime",
  });
  assert.deepEqual(
    parseExtensionUiUrl(
      new URL("spirit://extension-ui/view/built-in%2Fdemo/setup/inst-1/assets/app.js"),
    ),
    {
      kind: "view",
      extensionId: "built-in/demo",
      contributionId: "setup",
      instanceId: "inst-1",
      assetPath: "assets/app.js",
    },
  );
  assert.deepEqual(
    parseExtensionUiUrl(new URL("spirit://extension-ui/tab-icon/built-in%2Fdemo/icons/logo.svg")),
    {
      kind: "tab-icon",
      extensionId: "built-in/demo",
      iconPath: "icons/logo.svg",
    },
  );
  assert.equal(
    parseExtensionUiUrl(new URL("spirit://extension-ui/tab/built-in%2Fdemo/a/i/%2E%2E/secret"))
      .kind,
    "invalid",
  );
});

test("injectExtensionPageRuntime supports default and custom runtimeSrc and escapes attributes", () => {
  const html = "<!doctype html><html><head><title>Page</title></head><body></body></html>";
  assert.equal(
    injectExtensionPageRuntime(html),
    `<!doctype html><html><head><script src="${product.urlProtocol}://extension-ui/page-runtime.js"></script><title>Page</title></head><body></body></html>`,
  );
  assert.equal(
    injectExtensionPageRuntime(html, "/api/extension-ui/page-runtime.js?v=1&x=2"),
    '<!doctype html><html><head><script src="/api/extension-ui/page-runtime.js?v=1&amp;x=2"></script><title>Page</title></head><body></body></html>',
  );
});

test("buildExtensionPageCsp defaults to 'self' and accepts custom assetOriginPrefix", () => {
  assert.equal(buildExtensionPageCsp(), EXTENSION_PAGE_CSP);
  assert.match(EXTENSION_PAGE_CSP, /(?:^|; )sandbox allow-scripts;/);
  assert.match(EXTENSION_PAGE_CSP, /script-src 'self'/);
  const webCsp = buildExtensionPageCsp({ assetOriginPrefix: "http://127.0.0.1:4100/api/ext/" });
  assert.match(webCsp, /script-src http:\/\/127\.0\.0\.1:4100\/api\/ext\//);
  assert.match(webCsp, /style-src http:\/\/127\.0\.0\.1:4100\/api\/ext\/ 'unsafe-inline'/);
  assert.match(webCsp, /frame-src 'none'/);
  assert.equal(extensionAssetMimeType("bundle.mjs"), "text/javascript; charset=utf-8");
  assert.equal(extensionAssetMimeType("unknown.bin"), "application/octet-stream");
});

test("shouldBlockExtensionTabNavigation blocks cross-document navigation from extension pages", () => {
  const current = `${product.urlProtocol}://extension-ui/view/built-in%2Fdemo/setup/i1/index.html`;
  assert.equal(shouldBlockExtensionTabNavigation(current, "https://example.test"), true);
  assert.equal(shouldBlockExtensionTabNavigation(current, current), false);
});

test("assertResolvedViewFilePathReal rejects symlink escape outside extension root", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "spirit-ext-ui-realpath-"));
  const extDir = path.join(root, "ext");
  const outsideFile = path.join(root, "secret.txt");
  const insideDir = path.join(extDir, "ui");
  const insideFile = path.join(insideDir, "index.html");
  const escapingLink = path.join(insideDir, "escape.html");
  const safeLink = path.join(insideDir, "alias.html");
  try {
    await mkdir(insideDir, { recursive: true });
    await writeFile(outsideFile, "secret", "utf8");
    await writeFile(insideFile, "<!doctype html><html></html>", "utf8");
    await symlink(outsideFile, escapingLink);
    await symlink(insideFile, safeLink);

    assert.equal(assertResolvedViewFilePath(escapingLink, extDir), path.resolve(escapingLink));
    await assert.rejects(
      () => assertResolvedViewFilePathReal(escapingLink, extDir),
      /escapes the extension directory/,
    );
    const resolvedSafe = await assertResolvedViewFilePathReal(safeLink, extDir);
    assert.ok(resolvedSafe.endsWith(path.join("ui", "index.html")));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
