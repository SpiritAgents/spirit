import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { ProviderAuthorizationContext } from "@spiritagent/provider";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { authorize } from "./authorization.js";

const { signedIn, spawn, authenticate } = vi.hoisted(() => ({
  signedIn: vi.fn<() => Promise<boolean>>(),
  spawn: vi.fn(),
  authenticate: vi.fn(),
}));
vi.mock("./cli.js", () => ({
  resolveCommand: async () => ({ executable: "/fixture/cli" }),
  signedIn,
}));
vi.mock("node:child_process", () => ({ spawn }));
vi.mock("@spiritagent/acp-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@spiritagent/acp-client")>()),
  withAcpConnection: (_command: unknown, _options: unknown, run: CallableFunction) =>
    run({ authenticate }, { authMethods: [{ id: "oauth-personal" }] }),
}));

function context(loopbackAvailable: boolean, code = "") {
  return {
    loopbackAvailable,
    signal: AbortSignal.timeout(2000),
    requestAuthorizationCode: vi.fn(async () => code),
  } as unknown as ProviderAuthorizationContext;
}

function fakeLogin() {
  const url = "https://accounts.google.com/auth?client_id=fixture&redirect_uri=fixture";
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn(),
  });
  spawn.mockImplementationOnce(() => {
    queueMicrotask(() => {
      child.stderr.write(url.slice(0, -1));
      child.stderr.write(url.slice(-1) + "\n");
    });
    return child;
  });
  child.stdin.on("finish", () => child.emit("close", 0));
  return { child, url };
}

describe("CLI authorization", () => {
  beforeEach(() => vi.resetAllMocks());
  it("reuses a signed-in CLI without invoking either authorization path", async () => {
    signedIn.mockResolvedValue(true);
    const steps = authorize(context(true));
    expect((await steps.next()).value).toEqual({ type: "completed", credentials: {} });
    expect((await steps.next()).done).toBe(true);
    expect(authenticate).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
  });
  it("waits for a local sign-in and rechecks status before completing", async () => {
    signedIn.mockResolvedValue(false);
    authenticate.mockResolvedValue({});
    const steps = authorize(context(true));
    expect((await steps.next()).value).toEqual({ type: "waiting" });
    await expect(steps.next()).rejects.toThrow("not signed in");
    expect(authenticate).toHaveBeenCalledWith({ methodId: "oauth-personal" });
    expect(signedIn).toHaveBeenCalledTimes(2);
  });
  it("returns the full link and delivers only a single-line code over stdin", async () => {
    signedIn.mockResolvedValueOnce(false).mockResolvedValue(true);
    const { child, url } = fakeLogin();
    const steps = authorize(context(false, "test-code"));
    expect((await steps.next()).value).toEqual({ type: "authorization-code", url });
    expect(spawn).toHaveBeenCalledWith(
      "/fixture/cli",
      ["login", "--no-browser"],
      expect.anything(),
    );
    expect((await steps.next()).value).toEqual({ type: "completed", credentials: {} });
    expect(child.stdin.read().toString()).toBe("test-code\n");
    expect(authenticate).not.toHaveBeenCalled();
  });
  it("terminates the pending CLI without forwarding multi-line input", async () => {
    signedIn.mockResolvedValue(false);
    const { child } = fakeLogin();
    const steps = authorize(context(false, "one\ntwo"));
    await steps.next();
    await expect(steps.next()).rejects.toThrow("Invalid");
    expect(child.stdin.read()).toBeNull();
    expect(child.kill).toHaveBeenCalled();
  });
});
