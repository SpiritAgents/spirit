import assert from "node:assert/strict";
import {
  mkdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, test, vi } from "vitest";

import { createTempDir } from "./fixtures/temp-dir.mjs";

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal();
  return { ...fs, readFile: vi.fn(fs.readFile), stat: vi.fn(fs.stat) };
});

vi.mock("electron", () => ({
  protocol: {
    registerSchemesAsPrivileged: vi.fn(),
    handle: vi.fn(),
  },
}));

import { createExtensionUiRequestHandler } from "../../electron/desktop-protocol.ts";

describe("extension-ui protocol caching and path-escape security", () => {
  test("caches page-runtime.js with stat validation and supports 304 ETag responses", async () => {
    const dir = createTempDir("spirit-proto-runtime-");
    const runtimePath = path.join(dir, "page-runtime.js");
    writeFileSync(runtimePath, "console.log('v1');", "utf8");

    const handler = createExtensionUiRequestHandler({
      resolveExtensionPageRuntimePath: () => runtimePath,
      resolveExtensionUiAsset: async () => null,
    });

    const url = new URL("spirit://extension-ui/page-runtime.js");
    const res1 = await handler.handle(url);
    assert.equal(res1.status, 200);
    assert.equal(await res1.text(), "console.log('v1');");
    const etag1 = res1.headers.get("etag");
    assert.ok(etag1);

    const res304 = await handler.handle(url, {
      headers: new Headers({ "if-none-match": etag1 }),
    });
    assert.equal(res304.status, 304);

    // Updating the file on disk invalidates the cached runtime bytes and ETag.
    writeFileSync(runtimePath, "console.log('v2-updated');", "utf8");
    const future = new Date(Date.now() + 5_000);
    utimesSync(runtimePath, future, future);

    const res2 = await handler.handle(url, {
      headers: new Headers({ "if-none-match": etag1 }),
    });
    assert.equal(res2.status, 200);
    assert.equal(await res2.text(), "console.log('v2-updated');");
    assert.notEqual(res2.headers.get("etag"), etag1);
  });

  test("coalesces concurrent asset resolutions, caches within TTL, and clears on invalidate", async () => {
    const dir = createTempDir("spirit-proto-cache-");
    const extRoot = path.join(dir, "ext");
    const uiDir = path.join(extRoot, "ui");
    mkdirSync(path.join(uiDir, "assets"), { recursive: true });
    writeFileSync(path.join(uiDir, "index.html"), "<html><head></head><body>ok</body></html>");
    writeFileSync(path.join(uiDir, "assets", "a.js"), "export const a = 1;");
    writeFileSync(path.join(uiDir, "assets", "b.js"), "export const b = 2;");

    let clock = 1_000;
    const resolveExtensionUiAsset = vi.fn(async () => ({
      extensionRoot: extRoot,
      filePath: path.join(uiDir, "index.html"),
    }));

    const handler = createExtensionUiRequestHandler(
      {
        resolveExtensionPageRuntimePath: () => path.join(dir, "missing.js"),
        resolveExtensionUiAsset,
      },
      { resolutionTtlMs: 5_000, now: () => clock },
    );

    const urls = [
      new URL("spirit://extension-ui/tab/personal%2Fdemo/browser/inst-1/index.html"),
      new URL("spirit://extension-ui/tab/personal%2Fdemo/browser/inst-1/assets/a.js"),
      new URL("spirit://extension-ui/tab/personal%2Fdemo/browser/inst-1/assets/b.js"),
    ];

    // Parallel requests for the same contribution share one RPC resolution.
    const responses = await Promise.all(urls.map((u) => handler.handle(u)));
    for (const res of responses) {
      assert.equal(res.status, 200);
    }
    assert.equal(resolveExtensionUiAsset.mock.calls.length, 1);

    // Repeat within TTL hits both resolution and file caches.
    const hit = await handler.handle(urls[1]);
    assert.equal(hit.status, 200);
    assert.equal(await hit.text(), "export const a = 1;");
    assert.equal(resolveExtensionUiAsset.mock.calls.length, 1);

    // Explicit invalidation forces re-resolution.
    handler.invalidate("personal/demo");
    const afterInvalidate = await handler.handle(urls[1]);
    assert.equal(afterInvalidate.status, 200);
    assert.equal(resolveExtensionUiAsset.mock.calls.length, 2);

    // Advancing past TTL expires the cached resolution.
    clock += 6_000;
    const afterTtl = await handler.handle(urls[2]);
    assert.equal(afterTtl.status, 200);
    assert.equal(resolveExtensionUiAsset.mock.calls.length, 3);
  });

  describe("overlapping tab asset reads", () => {
    afterEach(() => {
      readFile.mockReset();
      stat.mockReset();
    });

    async function holdFirstRead() {
      const extensionRoot = createTempDir("spirit-proto-overlap-");
      const filePath = path.join(extensionRoot, "app.js");
      writeFileSync(filePath, "export const value = 1;");
      const handler = createExtensionUiRequestHandler({
        resolveExtensionPageRuntimePath: () => "",
        resolveExtensionUiAsset: async () => ({
          extensionRoot,
          filePath: path.join(extensionRoot, "index.html"),
        }),
      });
      const request = (id) =>
        handler.handle(new URL(`spirit://extension-ui/tab/personal%2Fdemo/tool/${id}/app.js`));
      const started = Promise.withResolvers();
      const pending = Promise.withResolvers();
      readFile.mockClear().mockImplementationOnce(() => {
        started.resolve();
        return pending.promise;
      });
      stat.mockClear();
      const first = request("first");
      await started.promise;
      return { handler, request, filePath, pending, first };
    }

    test("validates each request, shares a cold read and retries after failure", async () => {
      const { request, first, pending } = await holdFirstRead();
      const second = request("second");
      await vi.waitFor(() => {
        assert.equal(stat.mock.settledResults.filter((r) => r.type === "fulfilled").length, 2);
      });
      pending.reject(new Error("read failed"));
      assert.equal((await first).status, 404);
      assert.equal((await second).status, 404);
      assert.equal(readFile.mock.calls.length, 1);
      assert.equal(await (await request("retry")).text(), "export const value = 1;");
    });

    for (const change of ["invalidation", "file replacement"]) {
      test(`isolates newer responses after ${change} while a read is pending`, async () => {
        const { handler, request, filePath, first, pending } = await holdFirstRead();
        if (change === "invalidation") {
          handler.invalidate("personal/demo");
        } else {
          renameSync(filePath, filePath + ".old");
          writeFileSync(filePath, "export const value = 2;");
        }
        const expected =
          change === "invalidation" ? "export const value = 1;" : "export const value = 2;";
        assert.equal(await (await request("new")).text(), expected);
        pending.resolve(Buffer.from("old content"));
        assert.equal(await (await first).text(), "old content");
        assert.equal(await (await request("again")).text(), expected);
        assert.equal(readFile.mock.calls.length, 2);
      });
    }
  });

  test("rejects symlink path escapes even after an asset path was previously cached", async () => {
    const dir = createTempDir("spirit-proto-escape-");
    const extRoot = path.join(dir, "ext");
    const uiDir = path.join(extRoot, "ui");
    const assetsDir = path.join(uiDir, "assets");
    mkdirSync(assetsDir, { recursive: true });
    const secretFile = path.join(dir, "secret.txt");
    writeFileSync(secretFile, "TOP_SECRET", "utf8");

    const assetFile = path.join(assetsDir, "app.js");
    writeFileSync(assetFile, "export const safe = true;", "utf8");
    writeFileSync(path.join(uiDir, "index.html"), "<html><head></head><body>ok</body></html>");

    const handler = createExtensionUiRequestHandler({
      resolveExtensionPageRuntimePath: () => path.join(dir, "missing.js"),
      resolveExtensionUiAsset: async () => ({
        extensionRoot: extRoot,
        filePath: path.join(uiDir, "index.html"),
      }),
    });

    const assetUrl = new URL(
      "spirit://extension-ui/tab/personal%2Fdemo/browser/inst-1/assets/app.js",
    );
    const okRes = await handler.handle(assetUrl);
    assert.equal(okRes.status, 200);
    assert.equal(await okRes.text(), "export const safe = true;");

    // Replace the cached asset file with a symlink escaping extensionRoot.
    unlinkSync(assetFile);
    symlinkSync(secretFile, assetFile);

    const escapedFileRes = await handler.handle(assetUrl);
    assert.equal(escapedFileRes.status, 404);

    // Restore a legitimate file, cache it again, then swap the parent directory to an escaping symlink.
    unlinkSync(assetFile);
    writeFileSync(assetFile, "export const safe2 = true;", "utf8");
    assert.equal((await handler.handle(assetUrl)).status, 200);

    const outsideDir = path.join(dir, "outside");
    mkdirSync(outsideDir, { recursive: true });
    writeFileSync(path.join(outsideDir, "app.js"), "LEAKED_OUTSIDE", "utf8");
    rmSync(assetsDir, { recursive: true, force: true });
    symlinkSync(outsideDir, assetsDir);

    const escapedDirRes = await handler.handle(assetUrl);
    assert.equal(escapedDirRes.status, 404);
  });

  test("rejects inode-preserving parent directory move + symlink after caching", async () => {
    const dir = createTempDir("spirit-proto-inode-move-");
    const extRoot = path.join(dir, "ext");
    const uiDir = path.join(extRoot, "ui");
    const assetsDir = path.join(uiDir, "assets");
    mkdirSync(assetsDir, { recursive: true });
    writeFileSync(path.join(uiDir, "index.html"), "<html><head></head><body>ok</body></html>");
    writeFileSync(path.join(assetsDir, "app.js"), "export const v = 1;", "utf8");

    const handler = createExtensionUiRequestHandler({
      resolveExtensionPageRuntimePath: () => path.join(dir, "missing.js"),
      resolveExtensionUiAsset: async () => ({
        extensionRoot: extRoot,
        filePath: path.join(uiDir, "index.html"),
      }),
    });

    const assetUrl = new URL(
      "spirit://extension-ui/tab/personal%2Fdemo/browser/inst-1/assets/app.js",
    );
    assert.equal((await handler.handle(assetUrl)).status, 200);

    // Move the cached directory outside extensionRoot (preserving file inode/dev/mtime/size)
    // and replace it with a symlink pointing outside.
    const movedOutside = path.join(dir, "moved-assets");
    renameSync(assetsDir, movedOutside);
    symlinkSync(movedOutside, assetsDir);

    const afterMove = await handler.handle(assetUrl);
    assert.equal(afterMove.status, 404);
  });

  test("invalidate() fences in-flight resolutions so stale pre-mutation responses are not cached", async () => {
    const dir = createTempDir("spirit-proto-inflight-");
    const extRoot = path.join(dir, "ext");
    const uiDir = path.join(extRoot, "ui");
    mkdirSync(uiDir, { recursive: true });
    writeFileSync(path.join(uiDir, "index.html"), "<html><head></head><body>ok</body></html>");

    const firstDeferred = Promise.withResolvers();
    let calls = 0;
    const resolveExtensionUiAsset = vi.fn(() => {
      calls += 1;
      if (calls === 1) {
        return firstDeferred.promise;
      }
      return Promise.resolve(null);
    });

    const handler = createExtensionUiRequestHandler({
      resolveExtensionPageRuntimePath: () => path.join(dir, "missing.js"),
      resolveExtensionUiAsset,
    });

    const url = new URL("spirit://extension-ui/tab/personal%2Fdemo/browser/inst-1/index.html");
    const inflightReq = handler.handle(url);

    // Extension is disabled while the initial resolution RPC is still in flight.
    handler.invalidate("personal/demo");
    firstDeferred.resolve({
      extensionRoot: extRoot,
      filePath: path.join(uiDir, "index.html"),
    });
    await inflightReq;

    // Subsequent request must NOT serve the invalidated pre-mutation cached entry.
    const nextRes = await handler.handle(url);
    assert.equal(nextRes.status, 404);
    assert.equal(calls, 2);
  });
});
