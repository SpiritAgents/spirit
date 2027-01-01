import { EventEmitter } from "node:events";
import { homedir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import type { ProviderAuthorizationContext } from "@spiritagent/provider";
import { beforeEach, expect, it, vi } from "vitest";
import { authorize } from "./authorization.js";
import { findCommand } from "./cli.js";
import { installCli } from "./install.js";

const { spawn, terminate, stat, access } = vi.hoisted(() => ({
  spawn: vi.fn(),
  terminate: vi.fn(),
  stat: vi.fn(),
  access: vi.fn(),
}));

vi.mock("node:child_process", () => ({ spawn }));
vi.mock("node:fs/promises", () => ({ stat, access }));
vi.mock("@spiritagent/process/process-tree", () => ({ terminateProcessTree: terminate }));

const executable = path.join(
  homedir(),
  ".local",
  "bin",
  process.platform === "win32" ? "agy.exe" : "agy",
);

function context() {
  return { signal: new AbortController().signal } as ProviderAuthorizationContext;
}

function processStub() {
  return Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  });
}

function finish(status: number, output = "") {
  spawn.mockImplementationOnce(() => {
    const child = processStub();
    queueMicrotask(() => {
      child.stdout.write(output);
      child.emit("close", status);
    });
    return child;
  });
}

function placeBinary() {
  spawn.mockImplementationOnce(() => {
    const child = processStub();
    queueMicrotask(() => {
      stat.mockImplementation(async (file) => {
        if (file !== executable) throw Object.assign(new Error("Missing"), { code: "ENOENT" });
        return { isFile: () => true };
      });
      child.stderr.write("The install directory is not on PATH.");
      child.emit("close", 0);
    });
    return child;
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  stat.mockRejectedValue(Object.assign(new Error("Missing"), { code: "ENOENT" }));
});

it("starts ACP with telemetry disabled and leaves terminal restrictions to the CLI", async () => {
  stat.mockResolvedValue({ isFile: () => true });
  access.mockResolvedValue(undefined);
  expect((await findCommand())?.args).toEqual([
    "acp",
    "--include-default-customizations=false",
    "--disable-telemetry",
  ]);
});

it("never offers to install over an inaccessible executable", async () => {
  stat.mockResolvedValue({ isFile: () => true });
  access.mockRejectedValue(Object.assign(new Error("Denied"), { code: "EACCES" }));
  await expect(authorize(context()).next()).rejects.toThrow("Unable to access");
  expect(spawn).not.toHaveBeenCalled();
});

it("does not start an installer on unconfirmed advancement", async () => {
  const steps = authorize(context());
  expect((await steps.next()).value).toMatchObject({ type: "install-required" });
  await expect(steps.next()).rejects.toThrow("not confirmed");
  expect(spawn).not.toHaveBeenCalled();
});

it("requires fresh approval after failure, verifies the installed path and resumes sign-in", async () => {
  const steps = authorize(context());
  const first = (await steps.next()).value;
  if (first?.type !== "install-required") throw new Error("Missing installation prompt");
  expect(spawn).not.toHaveBeenCalled();
  finish(1, "Download failed");
  expect((await steps.next({ confirmInstall: first.requestId })).value).toMatchObject({
    type: "installing",
  });
  const retry = (await steps.next()).value;
  if (retry?.type !== "install-required") throw new Error("Missing retry prompt");
  expect(retry.requestId).not.toBe(first.requestId);
  expect(retry.error).toMatch(/Download failed/);
  expect(spawn).toHaveBeenCalledTimes(1);
  await steps.next({ confirmInstall: retry.requestId });
  placeBinary();
  finish(0, "1.0.0");
  finish(0);
  expect((await steps.next()).value).toEqual({ type: "completed", credentials: {} });
  expect(spawn.mock.calls[1][2].stdio[0]).toBe("ignore");
  expect(spawn.mock.calls.slice(2).map((call) => call.slice(0, 2))).toEqual([
    [executable, ["--version"]],
    [executable, ["login", "--status"]],
  ]);
});

it("requires a discoverable and working binary even after a successful installer exit", async () => {
  const steps = authorize(context());
  const first = (await steps.next()).value;
  if (first?.type !== "install-required") throw new Error("Missing installation prompt");
  await steps.next({ confirmInstall: first.requestId });
  finish(0);
  const missing = (await steps.next()).value;
  if (missing?.type !== "install-required") throw new Error("Expected missing CLI");
  expect(missing.error).toMatch(/could not find/);
  await steps.next({ confirmInstall: missing.requestId });
  placeBinary();
  finish(0, "unexpected output");
  const broken = (await steps.next()).value;
  if (broken?.type !== "install-required") throw new Error("Expected failed verification");
  expect(broken.error).toMatch(/version/);
  expect(spawn).toHaveBeenCalledTimes(3);
  await steps.next({ confirmInstall: broken.requestId });
  finish(1);
  placeBinary();
  finish(0, "1.0.0");
  finish(0);
  expect((await steps.next()).value).toMatchObject({ type: "completed" });
});

it("cancels the whole installation tree and prevents simultaneous installs", async () => {
  const controller = new AbortController();
  const child = processStub();
  let notify!: () => void;
  const started = new Promise<void>((resolve) => {
    notify = resolve;
  });
  spawn.mockImplementationOnce(() => {
    notify();
    return child;
  });
  terminate.mockImplementation(async () => child.emit("close", null));
  const pending = installCli(controller.signal);
  await started;
  await expect(installCli(controller.signal)).rejects.toThrow("in progress");
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(terminate).toHaveBeenCalledExactlyOnceWith(child);
  expect(spawn).toHaveBeenCalledTimes(1);
});
