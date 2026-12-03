import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { createDesktopHttpHost, type DesktopHttpHost } from "./http-host.js";
import { closeDesktopWebHostDeviceConnections } from "./web-host-state.js";

describe("createDesktopHttpHost Web Host extension UI routes and security", () => {
  let host: DesktopHttpHost | undefined;
  const tempDirs: string[] = [];

  afterEach(async () => {
    if (host) {
      await host.stop();
      host = undefined;
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      await rm(dir, { recursive: true, force: true });
    }
  });

  async function createFixtureTree() {
    const base = await mkdtemp(path.join(os.tmpdir(), "spirit-http-ext-ui-"));
    tempDirs.push(base);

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
    await writeFile(appJsPath, "export const ok = true;\n", "utf8");
    await writeFile(iconSvgPath, '<svg xmlns="http://www.w3.org/2000/svg"></svg>', "utf8");
    await writeFile(runtimePath, "window.__spiritPageRuntimeLoaded = true;\n", "utf8");
    await writeFile(outsideSecretPath, "TOP_SECRET_DATA", "utf8");

    const escapedSymlinkPath = path.join(assetsDir, "escape.txt");
    await symlink(outsideSecretPath, escapedSymlinkPath);

    return {
      base,
      extRoot,
      indexPath,
      appJsPath,
      iconSvgPath,
      runtimePath,
      outsideSecretPath,
      escapedSymlinkPath,
    };
  }

  async function startExtensionHost(options?: {
    extRoot?: string;
    indexPath?: string;
    iconSvgPath?: string;
    runtimePath?: string;
    grantTtlMs?: number;
    onCommand?: (command: string, payload: unknown) => Promise<unknown>;
  }) {
    const revokedListeners = new Set<(deviceId: string) => void>();
    const invoked: Array<{ command: string; payload: unknown }> = [];

    host = createDesktopHttpHost({
      host: "127.0.0.1",
      port: 0,
      extensionUiPageRuntimePath: options?.runtimePath,
      extensionUiGrantTtlMs: options?.grantTtlMs,
      auth: {
        async requestAccess(token) {
          if (token === "device-a-token") {
            return {
              code: "OK",
              device: {
                id: "dev-a",
                name: "Device A",
                createdAt: new Date().toISOString(),
                lastSeenAt: new Date().toISOString(),
              },
            };
          }
          if (token === "device-b-token") {
            return {
              code: "OK",
              device: {
                id: "dev-b",
                name: "Device B",
                createdAt: new Date().toISOString(),
                lastSeenAt: new Date().toISOString(),
              },
            };
          }
          return { code: "TOKEN_REQUIRED" };
        },
        onDeviceRevoked(listener) {
          revokedListeners.add(listener);
          return () => revokedListeners.delete(listener);
        },
      },
      async invokeHostCommand(command, payload) {
        invoked.push({ command, payload });
        if (options?.onCommand) {
          return options.onCommand(command, payload);
        }
        if (command === "resolveExtensionUiAsset" && options?.extRoot) {
          const req = (
            payload as {
              request?: { kind?: string; extensionId?: string; id?: string; path?: string };
            }
          )?.request;
          if (req?.extensionId === "personal/demo") {
            if (
              (req.kind === "view" || req.kind === "tab") &&
              req.id === "setup" &&
              options.indexPath
            ) {
              return { filePath: options.indexPath, extensionRoot: options.extRoot };
            }
            if (req.kind === "icon" && req.path === "icons/logo.svg" && options.iconSvgPath) {
              return { filePath: options.iconSvgPath, extensionRoot: options.extRoot };
            }
          }
          return null;
        }
        return { ok: true, command };
      },
      logger: { log() {}, error() {} },
    });

    const state = await host.start();
    return {
      baseUrl: state.url!,
      origin: new URL(state.url!).origin,
      invoked,
      authHeaders: (token = "device-a-token") => ({
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      }),
      revokeDevice: (deviceId: string) => {
        for (const listener of revokedListeners) {
          listener(deviceId);
        }
      },
    };
  }

  it("rejects unauthenticated requests and invalid/unscoped extension UI routes with 401", async () => {
    const fixture = await createFixtureTree();
    const { baseUrl } = await startExtensionHost(fixture);

    // No grant token / unknown grant token
    const missingTokenRes = await fetch(
      `${baseUrl}/api/extension-ui/s/unknown-token/view/personal%2Fdemo/setup/inst-1/index.html`,
    );
    expect(missingTokenRes.status).toBe(401);

    // Unauthenticated attempt on non-grant path (no bypass route exists)
    const bypassAttempt = await fetch(
      `${baseUrl}/api/extension-ui/view/personal%2Fdemo/setup/inst-1/index.html`,
    );
    expect(bypassAttempt.status).toBe(401);

    // Unauthenticated ui-grant mint attempt
    const grantAttempt = await fetch(`${baseUrl}/api/extensions/ui-grant`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kind: "view",
        extensionId: "personal/demo",
        contributionId: "setup",
        instanceId: "inst-1",
      }),
    });
    expect(grantAttempt.status).toBe(401);
  });

  it("serves index.html with injected scoped page-runtime.js, aligned CSP, and security headers", async () => {
    const fixture = await createFixtureTree();
    const { baseUrl, origin, authHeaders } = await startExtensionHost(fixture);

    const grantRes = await fetch(`${baseUrl}/api/extensions/ui-grant`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({
        kind: "view",
        extensionId: "personal/demo",
        contributionId: "setup",
        instanceId: "inst-1",
        channelId: "chan-1",
      }),
    });
    expect(grantRes.status).toBe(200);
    const { url: grantedUrl } = (await grantRes.json()) as { url: string };
    expect(grantedUrl).toMatch(
      /^\/api\/extension-ui\/s\/[A-Za-z0-9_-]+\/view\/personal%2Fdemo\/setup\/inst-1\/index\.html\?channelId=chan-1$/u,
    );

    const token = grantedUrl.split("/")[4]!;
    const expectedPrefix = `${origin}/api/extension-ui/s/${token}/`;

    // Fetch granted index.html WITHOUT Bearer header (iframe semantics)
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

    // Fetch scoped page-runtime.js
    const runtimeRes = await fetch(`${baseUrl}/api/extension-ui/s/${token}/page-runtime.js`);
    expect(runtimeRes.status).toBe(200);
    expect(runtimeRes.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(runtimeRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(runtimeRes.headers.get("cache-control")).toBe("no-store");
    expect(await runtimeRes.text()).toContain("__spiritPageRuntimeLoaded");

    // Fetch static asset within the same view scope
    const assetRes = await fetch(
      `${baseUrl}/api/extension-ui/s/${token}/view/personal%2Fdemo/setup/inst-1/assets/app.js`,
    );
    expect(assetRes.status).toBe(200);
    expect(assetRes.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(await assetRes.text()).toContain("export const ok = true");
  });

  it("enforces scope boundaries and serves SVG tab-icon with strict script-free CSP", async () => {
    const fixture = await createFixtureTree();
    const { baseUrl, authHeaders } = await startExtensionHost(fixture);

    // Mint view grant for personal/demo/setup/inst-1
    const viewGrantRes = await fetch(`${baseUrl}/api/extensions/ui-grant`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({
        kind: "view",
        extensionId: "personal/demo",
        contributionId: "setup",
        instanceId: "inst-1",
      }),
    });
    const { url: viewUrl } = (await viewGrantRes.json()) as { url: string };
    const viewToken = viewUrl.split("/")[4]!;

    // Cross-extension attempt
    const crossExt = await fetch(
      `${baseUrl}/api/extension-ui/s/${viewToken}/view/personal%2Fother/setup/inst-1/index.html`,
    );
    expect(crossExt.status).toBe(403);

    // Cross-contribution attempt
    const crossContrib = await fetch(
      `${baseUrl}/api/extension-ui/s/${viewToken}/view/personal%2Fdemo/other/inst-1/index.html`,
    );
    expect(crossContrib.status).toBe(403);

    // Cross-instance attempt
    const crossInstance = await fetch(
      `${baseUrl}/api/extension-ui/s/${viewToken}/view/personal%2Fdemo/setup/inst-2/index.html`,
    );
    expect(crossInstance.status).toBe(403);

    // Cross-kind attempt (tab vs view)
    const crossKind = await fetch(
      `${baseUrl}/api/extension-ui/s/${viewToken}/tab/personal%2Fdemo/setup/inst-1/index.html`,
    );
    expect(crossKind.status).toBe(403);

    // Mint tab-icon grant
    const iconGrantRes = await fetch(`${baseUrl}/api/extensions/ui-grant`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({
        kind: "tab-icon",
        extensionId: "personal/demo",
        iconPath: "icons/logo.svg",
      }),
    });
    expect(iconGrantRes.status).toBe(200);
    const { url: iconUrl } = (await iconGrantRes.json()) as { url: string };
    const iconToken = iconUrl.split("/")[4]!;

    const svgRes = await fetch(`${baseUrl}${iconUrl}`);
    expect(svgRes.status).toBe(200);
    expect(svgRes.headers.get("content-type")).toBe("image/svg+xml");
    expect(svgRes.headers.get("content-security-policy")).toBe(
      "default-src 'none'; script-src 'none'",
    );
    expect(svgRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(svgRes.headers.get("cache-control")).toBe("no-store");

    // tab-icon grant cannot fetch page-runtime.js
    const iconRuntimeRes = await fetch(
      `${baseUrl}/api/extension-ui/s/${iconToken}/page-runtime.js`,
    );
    expect(iconRuntimeRes.status).toBe(403);
  });

  it("blocks path traversal (.. and %2e%2e) and symlink escapes outside extension root", async () => {
    const fixture = await createFixtureTree();
    const { baseUrl, authHeaders } = await startExtensionHost(fixture);

    const grantRes = await fetch(`${baseUrl}/api/extensions/ui-grant`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({
        kind: "view",
        extensionId: "personal/demo",
        contributionId: "setup",
        instanceId: "inst-1",
      }),
    });
    const { url: grantedUrl } = (await grantRes.json()) as { url: string };
    const token = grantedUrl.split("/")[4]!;

    // Encoded .. traversal
    const encodedTraversal = await fetch(
      `${baseUrl}/api/extension-ui/s/${token}/view/personal%2Fdemo/setup/inst-1/%2e%2e/%2e%2e/secret.txt`,
    );
    expect(encodedTraversal.status).toBe(400);

    // Unencoded .. traversal (using raw HTTP path preservation check)
    const nestedEncodedTraversal = await fetch(
      `${baseUrl}/api/extension-ui/s/${token}/view/personal%2Fdemo/setup/inst-1/assets/%2E%2E/%2E%2E/%2E%2E/secret.txt`,
    );
    expect(nestedEncodedTraversal.status).toBe(400);

    // Symlink escape inside extension assets pointing outside extensionRoot
    const symlinkEscape = await fetch(
      `${baseUrl}/api/extension-ui/s/${token}/view/personal%2Fdemo/setup/inst-1/assets/escape.txt`,
    );
    expect(symlinkEscape.status).toBe(403);
    expect(await symlinkEscape.text()).not.toContain("TOP_SECRET_DATA");
  });

  it("immediately revokes grants when their device is revoked, without affecting other devices", async () => {
    const fixture = await createFixtureTree();
    const { baseUrl, authHeaders, revokeDevice } = await startExtensionHost(fixture);

    const grantARes = await fetch(`${baseUrl}/api/extensions/ui-grant`, {
      method: "POST",
      headers: authHeaders("device-a-token"),
      body: JSON.stringify({
        kind: "view",
        extensionId: "personal/demo",
        contributionId: "setup",
        instanceId: "inst-a",
      }),
    });
    const { url: urlA } = (await grantARes.json()) as { url: string };

    const grantBRes = await fetch(`${baseUrl}/api/extensions/ui-grant`, {
      method: "POST",
      headers: authHeaders("device-b-token"),
      body: JSON.stringify({
        kind: "view",
        extensionId: "personal/demo",
        contributionId: "setup",
        instanceId: "inst-b",
      }),
    });
    const { url: urlB } = (await grantBRes.json()) as { url: string };

    expect((await fetch(`${baseUrl}${urlA}`)).status).toBe(200);
    expect((await fetch(`${baseUrl}${urlB}`)).status).toBe(200);

    // Revoke device A via auth callback
    revokeDevice("dev-a");
    expect((await fetch(`${baseUrl}${urlA}`)).status).toBe(401);
    expect((await fetch(`${baseUrl}${urlB}`)).status).toBe(200);

    // Revoke device B via web-host-state connection closer
    closeDesktopWebHostDeviceConnections("dev-b");
    expect((await fetch(`${baseUrl}${urlB}`)).status).toBe(401);
  });

  it("forwards authenticated extension action, view, tab, chrome, open-link, tool-tabs, and host-reply routes", async () => {
    const { baseUrl, authHeaders, invoked } = await startExtensionHost();

    const routes: Array<{ method: "GET" | "POST"; path: string; body?: unknown }> = [
      {
        method: "POST",
        path: "/api/extensions/action",
        body: { id: "personal/demo", actionId: "auth.start", params: { scope: "repo" } },
      },
      {
        method: "POST",
        path: "/api/extensions/view-request",
        body: {
          extensionId: "personal/demo",
          viewId: "setup",
          requestId: "req-1",
          method: "state.get",
          params: { page: 1 },
        },
      },
      {
        method: "POST",
        path: "/api/extensions/tab-request",
        body: {
          extensionId: "personal/demo",
          contributionId: "notes",
          instanceId: "tab-1",
          method: "notes.list",
          params: { limit: 10 },
        },
      },
      {
        method: "POST",
        path: "/api/extensions/tab-chrome",
        body: {
          extensionId: "personal/demo",
          instanceId: "tab-1",
          patch: { title: "Updated Notes", dirty: true },
        },
      },
      {
        method: "POST",
        path: "/api/extensions/open-link",
        body: { url: "https://example.com/pr/1", sourceTabId: "tab-1" },
      },
      {
        method: "GET",
        path: "/api/workspace/tool-tabs",
      },
      {
        method: "POST",
        path: "/api/workspace/tool-tabs",
        body: { expectedRevision: 3, tabs: [], activeTabId: "" },
      },
      {
        method: "POST",
        path: "/api/extensions/host-reply",
        body: { requestId: "host-req-1", ok: true, result: { response: 0 } },
      },
    ];

    for (const entry of routes) {
      const res = await fetch(`${baseUrl}${entry.path}`, {
        method: entry.method,
        headers: authHeaders(),
        ...(entry.body !== undefined ? { body: JSON.stringify(entry.body) } : {}),
      });
      expect(res.status).toBe(200);
    }

    // Missing requestId on host-reply returns 400
    const badReply = await fetch(`${baseUrl}/api/extensions/host-reply`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ ok: true }),
    });
    expect(badReply.status).toBe(400);

    expect(invoked).toEqual([
      {
        command: "invokeExtensionAction",
        payload: {
          request: { id: "personal/demo", actionId: "auth.start", params: { scope: "repo" } },
        },
      },
      {
        command: "invokeExtensionViewRequest",
        payload: {
          windowId: "web",
          extensionId: "personal/demo",
          viewId: "setup",
          requestId: "req-1",
          method: "state.get",
          params: { page: 1 },
        },
      },
      {
        command: "invokeExtensionTabRequest",
        payload: {
          windowId: "web",
          extensionId: "personal/demo",
          contributionId: "notes",
          instanceId: "tab-1",
          method: "notes.list",
          params: { limit: 10 },
        },
      },
      {
        command: "setExtensionTabChrome",
        payload: {
          windowId: "web",
          extensionId: "personal/demo",
          instanceId: "tab-1",
          patch: { title: "Updated Notes", dirty: true },
        },
      },
      {
        command: "openExtensionLink",
        payload: {
          windowId: "web",
          url: "https://example.com/pr/1",
          sourceTabId: "tab-1",
        },
      },
      {
        command: "getWorkspaceToolTabs",
        payload: { windowId: "web" },
      },
      {
        command: "syncWorkspaceToolTabs",
        payload: {
          windowId: "web",
          expectedRevision: 3,
          tabs: [],
          activeTabId: "",
        },
      },
      {
        command: "replyExtensionHostRequest",
        payload: {
          request: { requestId: "host-req-1", ok: true, result: { response: 0 } },
        },
      },
    ]);
  });
});
