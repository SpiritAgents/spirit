import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { get } from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ExtensionUiGrantRegistry } from "./extension-ui-grants.js";
import {
  createDesktopHttpHost,
  createDesktopHttpRequestHandler,
  type DesktopHttpHost,
} from "./http-host.js";
import { closeDesktopWebHostDeviceConnections } from "./web-host-state.js";

describe("Web Host extension UI grants", () => {
  const view = {
    kind: "view",
    extensionId: "personal/demo",
    contributionId: "setup",
    instanceId: "inst-1",
  };
  const revokeListeners = new Set<(deviceId: string) => void>();
  let host: DesktopHttpHost;
  let base: string;
  let baseUrl: string;

  beforeAll(async () => {
    base = await mkdtemp(path.join(os.tmpdir(), "spirit-http-ext-ui-"));
    const extRoot = path.join(base, "extensions", "personal", "demo");
    const uiDir = path.join(extRoot, "ui");
    const assetsDir = path.join(uiDir, "assets");
    const iconsDir = path.join(extRoot, "icons");
    await mkdir(assetsDir, { recursive: true });
    await mkdir(iconsDir, { recursive: true });

    const indexPath = path.join(uiDir, "index.html");
    const appJsPath = path.join(assetsDir, "app.js");
    const iconSvgPath = path.join(iconsDir, "logo.svg");
    const runtimePath = path.join(base, "page-runtime.js");
    const outsideSecretPath = path.join(base, "secret.txt");

    await writeFile(
      indexPath,
      "<!doctype html><html><head><title>Demo</title></head><body><h1>Hello</h1></body></html>",
      "utf8",
    );
    await writeFile(path.join(assetsDir, "template.html"), "<!doctype html><main></main>", "utf8");
    await writeFile(appJsPath, "export const ok = true;\n", "utf8");
    await writeFile(iconSvgPath, '<svg xmlns="http://www.w3.org/2000/svg"></svg>', "utf8");
    await writeFile(runtimePath, "window.__spiritPageRuntimeLoaded = true;\n", "utf8");
    await writeFile(outsideSecretPath, "TOP_SECRET_DATA", "utf8");

    const escapedSymlinkPath = path.join(assetsDir, "escape.txt");
    await symlink(outsideSecretPath, escapedSymlinkPath);

    host = createDesktopHttpHost({
      host: "127.0.0.1",
      port: 0,
      extensionUiPageRuntimePath: runtimePath,
      auth: {
        async requestAccess(token) {
          if (token !== "dev-a" && token !== "dev-b") return { code: "TOKEN_REQUIRED" };
          return {
            code: "OK",
            device: { id: token, name: token, createdAt: new Date().toISOString() },
          };
        },
        onDeviceRevoked(listener) {
          revokeListeners.add(listener);
          return () => revokeListeners.delete(listener);
        },
      },
      async invokeHostCommand(command, payload) {
        if (command !== "resolveExtensionUiAsset") return null;
        const { request } = payload as {
          request: { kind: string; extensionId: string; id?: string; path?: string };
        };
        if (request.extensionId !== view.extensionId) return null;
        if (
          (request.kind === "view" || request.kind === "page") &&
          request.id === view.contributionId
        ) {
          return { filePath: indexPath, extensionRoot: extRoot };
        }
        if (request.kind === "icon" && request.path === "icons/logo.svg") {
          return { filePath: iconSvgPath, extensionRoot: extRoot };
        }
        return null;
      },
      logger: { log() {}, error() {} },
    });
    baseUrl = (await host.start()).url!;
  });

  afterAll(async () => {
    await host?.stop();
    if (base) await rm(base, { recursive: true, force: true });
  });

  async function grant(scope: object, device = "dev-a") {
    const response = await fetch(`${baseUrl}/api/extensions/ui-grant`, {
      method: "POST",
      headers: { Authorization: `Bearer ${device}`, "Content-Type": "application/json" },
      body: JSON.stringify(scope),
    });
    expect(response.status).toBe(200);
    const { url } = (await response.json()) as { url: string };
    return { url, token: url.split("/")[4]! };
  }

  it("rejects unknown grants, unscoped paths and unauthenticated grant requests", async () => {
    for (const prefix of ["s/unknown-token/", ""]) {
      const response = await fetch(
        `${baseUrl}/api/extension-ui/${prefix}view/personal%2Fdemo/setup/inst-1/index.html`,
      );
      expect(response.status).toBe(401);
    }
    const response = await fetch(`${baseUrl}/api/extensions/ui-grant`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(view),
    });
    expect(response.status).toBe(401);
  });

  it("serves the scoped page runtime, CSP and assets without a bearer token", async () => {
    const { url: grantedUrl, token } = await grant({ ...view, channelId: "chan-1" });
    expect(grantedUrl).toMatch(
      /^\/api\/extension-ui\/s\/[A-Za-z0-9_-]+\/view\/personal%2Fdemo\/setup\/inst-1\/index\.html\?channelId=chan-1$/u,
    );

    const expectedPrefix = `${new URL(baseUrl).origin}/api/extension-ui/s/${token}/`;
    const htmlRes = await fetch(`${baseUrl}${grantedUrl}`);
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(htmlRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(htmlRes.headers.get("cache-control")).toBe("no-store");

    const csp = htmlRes.headers.get("content-security-policy") ?? "";
    expect(csp).toContain(`script-src ${expectedPrefix}`);
    expect(csp).toContain("frame-src 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'none'");
    expect(csp).toContain("form-action 'none'");

    const html = await htmlRes.text();
    expect(html).toContain(`<script src="/api/extension-ui/s/${token}/page-runtime.js"></script>`);

    const runtimeRes = await fetch(`${baseUrl}/api/extension-ui/s/${token}/page-runtime.js`);
    expect(runtimeRes.status).toBe(200);
    expect(runtimeRes.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(runtimeRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(runtimeRes.headers.get("cache-control")).toBe("no-store");
    expect(await runtimeRes.text()).toContain("__spiritPageRuntimeLoaded");

    const assetRes = await fetch(
      `${baseUrl}/api/extension-ui/s/${token}/view/personal%2Fdemo/setup/inst-1/assets/app.js`,
    );
    expect(assetRes.status).toBe(200);
    expect(assetRes.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(await assetRes.text()).toContain("export const ok = true");
  });

  it("serves a sidebar page and its assets only through that page's grant", async () => {
    const { url } = await grant({ ...view, kind: "page", channelId: "channel" });
    const pageUrl = new URL(url, baseUrl);
    expect(pageUrl.searchParams.get("channelId")).toBe("channel");
    const page = await fetch(pageUrl);
    expect(page.status).toBe(200);
    expect(page.headers.get("referrer-policy")).toBe("no-referrer");
    expect(page.headers.get("content-security-policy")).toContain("sandbox allow-scripts;");
    expect(await page.text()).toContain("page-runtime.js");
    const template = await fetch(new URL("assets/template.html", pageUrl));
    expect(template.status).toBe(200);
    expect(template.headers.get("content-security-policy")).toBe("sandbox; default-src 'none'");
    const asset = await fetch(new URL("assets/app.js", pageUrl));
    expect(asset.status).toBe(200);
    const viewAttempt = await fetch(pageUrl.href.replace("/page/", "/view/"));
    expect(viewAttempt.status).toBe(403);
  });

  it("binds grants to one extension, contribution, instance and kind", async () => {
    const { token } = await grant(view);
    for (const path of [
      "view/personal%2Fother/setup/inst-1",
      "view/personal%2Fdemo/other/inst-1",
      "view/personal%2Fdemo/setup/inst-2",
      "tab/personal%2Fdemo/setup/inst-1",
      "page/personal%2Fdemo/setup/inst-1",
    ]) {
      const response = await fetch(`${baseUrl}/api/extension-ui/s/${token}/${path}/index.html`);
      expect(response.status, path).toBe(403);
    }
  });

  it("serves SVG tab icons with script-free CSP and denies access to the page runtime", async () => {
    const { url: iconUrl, token: iconToken } = await grant({
      kind: "tab-icon",
      extensionId: view.extensionId,
      iconPath: "icons/logo.svg",
    });
    const svgRes = await fetch(`${baseUrl}${iconUrl}`);
    expect(svgRes.status).toBe(200);
    expect(svgRes.headers.get("content-type")).toBe("image/svg+xml");
    expect(svgRes.headers.get("content-security-policy")).toBe(
      "default-src 'none'; script-src 'none'",
    );
    expect(svgRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(svgRes.headers.get("cache-control")).toBe("no-store");

    const iconRuntimeRes = await fetch(
      `${baseUrl}/api/extension-ui/s/${iconToken}/page-runtime.js`,
    );
    expect(iconRuntimeRes.status).toBe(403);
  });

  it("blocks literal and encoded path traversal and symlink escapes", async () => {
    const { token } = await grant(view);
    const prefix = `/api/extension-ui/s/${token}/view/personal%2Fdemo/setup/inst-1/`;
    // Fetch would normalize dot segments before the request reaches the server.
    for (const path of ["../../secret.txt", "assets/%2E%2E/%2E%2E/%2E%2E/secret.txt"]) {
      const status = await new Promise<number | undefined>((resolve, reject) => {
        get(baseUrl, { path: prefix + path }, (response) => {
          response.resume();
          resolve(response.statusCode);
        }).on("error", reject);
      });
      expect(status, path).toBe(400);
    }
    const symlinkEscape = await fetch(`${baseUrl}${prefix}assets/escape.txt`);
    expect(symlinkEscape.status).toBe(403);
    expect(await symlinkEscape.text()).not.toContain("TOP_SECRET_DATA");
  });

  it("revokes only the selected device's grants through auth and connection callbacks", async () => {
    const { url: urlA } = await grant({ ...view, instanceId: "inst-a" }, "dev-a");
    const { url: urlB } = await grant({ ...view, instanceId: "inst-b" }, "dev-b");
    expect((await fetch(`${baseUrl}${urlA}`)).status).toBe(200);
    expect((await fetch(`${baseUrl}${urlB}`)).status).toBe(200);

    for (const revoke of revokeListeners) revoke("dev-a");
    expect((await fetch(`${baseUrl}${urlA}`)).status).toBe(401);
    expect((await fetch(`${baseUrl}${urlB}`)).status).toBe(200);

    closeDesktopWebHostDeviceConnections("dev-b");
    expect((await fetch(`${baseUrl}${urlB}`)).status).toBe(401);
  });

  it("prunes expired grants across default and mixed custom TTLs without dropping valid grants", () => {
    const registry = new ExtensionUiGrantRegistry(1_000);
    const iconScope = {
      kind: "tab-icon" as const,
      extensionId: view.extensionId,
      iconPath: "icons/logo.svg",
    };

    // Uniform default-TTL grants prune cleanly once expired.
    const first = registry.mint("dev-1", iconScope, { now: 1_000 });
    const second = registry.mint("dev-1", iconScope, { now: 1_500 });
    const third = registry.mint("dev-1", iconScope, { now: 2_100 });
    expect(registry.getValid(first.token, 2_100)).toBeUndefined();
    expect(registry.getValid(second.token, 2_100)?.token).toBe(second.token);
    expect(registry.getValid(third.token, 2_100)?.token).toBe(third.token);

    // Out-of-order custom TTL: shorter-lived grant minted AFTER a longer-lived grant still prunes on time.
    const longLived = registry.mint("dev-2", iconScope, { now: 3_000, ttlMs: 10_000 });
    const shortLived = registry.mint("dev-2", iconScope, { now: 3_000, ttlMs: 500 });
    registry.mint("dev-2", iconScope, { now: 3_600, ttlMs: 1_000 });
    expect(registry.getValid(shortLived.token, 3_600)).toBeUndefined();
    expect(registry.getValid(longLived.token, 3_600)?.token).toBe(longLived.token);
  });

  it("unsubscribes internal revocation listeners when standalone request handler is disposed", () => {
    const localRevokeListeners = new Set<(deviceId: string) => void>();
    const handler = createDesktopHttpRequestHandler({
      host: "127.0.0.1",
      invokeHostCommand: async () => ({}),
      auth: {
        requestAccess: async () => ({ code: "TOKEN_REQUIRED" }),
        onDeviceRevoked(listener) {
          localRevokeListeners.add(listener);
          return () => {
            localRevokeListeners.delete(listener);
          };
        },
      },
    });

    expect(localRevokeListeners.size).toBe(1);
    handler.dispose();
    expect(localRevokeListeners.size).toBe(0);
    // Disposing twice is idempotent.
    handler.dispose();
    expect(localRevokeListeners.size).toBe(0);
  });
});
