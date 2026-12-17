import { expect, it } from "vitest";
import { createDesktopHttpHost } from "./http-host.js";

it("advertises a separate MCP sandbox origin and closes it with the host", async () => {
  const host = createDesktopHttpHost({
    host: "127.0.0.1",
    port: 0,
    auth: {
      requestAccess: async () => ({
        code: "OK",
        device: { id: "dev-1", name: "Test", createdAt: new Date().toISOString() },
      }),
    },
    invokeHostCommand: async () => ({ sessionListRevision: 7 }),
    logger: { log() {}, error() {} },
  });
  const state = await host.start();
  try {
    const mainOrigin = new URL(state.url!).origin;
    const sandboxOrigin = new URL(state.sandboxUrl!).origin;
    expect(sandboxOrigin).not.toBe(mainOrigin);

    const sandboxRes = await fetch(state.sandboxUrl!);
    expect(sandboxRes.status).toBe(200);
    expect(sandboxRes.headers.get("content-type")).toContain("text/html");
    expect(sandboxRes.headers.get("content-security-policy")).toContain("frame-ancestors");
    expect(sandboxRes.headers.get("content-security-policy")).toContain(mainOrigin);
    expect(sandboxRes.headers.get("x-content-type-options")).toBe("nosniff");
    const sandboxHtml = await sandboxRes.text();
    expect(sandboxHtml).toContain("ui/notifications/sandbox-proxy-ready");

    const otherPathRes = await fetch(`${sandboxOrigin}/api/health`);
    expect(otherPathRes.status).toBe(404);

    const bootstrapRes = await fetch(`${state.url}/api/bootstrap`, {
      method: "POST",
      headers: {
        Authorization: "Bearer test-token",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({}),
    });
    expect(bootstrapRes.status).toBe(200);
    expect(await bootstrapRes.json()).toMatchObject({ mcpAppSandboxUrl: state.sandboxUrl });
  } finally {
    await host.stop();
  }
  await expect(fetch(state.sandboxUrl!)).rejects.toThrow();
});
