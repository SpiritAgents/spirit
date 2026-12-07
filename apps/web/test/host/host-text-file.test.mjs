import assert from "node:assert/strict";
import { mkdir, mkdtemp, symlink, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "vitest";

import {
  HostTextFileAccessDeniedError,
  readHostTextFile,
  statHostTextFile,
  writeHostTextFile,
} from "../../../../packages/sessions/dist/host/host-text-file.js";
import { createDesktopHttpRequestHandler } from "../../../../packages/http/dist/http-host.js";

test("readHostTextFile reads and writes files inside an allowed workspace root", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "spirit-host-text-"));
  const filePath = path.join(dir, "sample.txt");
  await writeFile(filePath, "hello host file", "utf8");
  const access = { allowedRoots: [dir] };

  try {
    const stat = await statHostTextFile(filePath, access);
    assert.equal(stat.exists, true);
    assert.equal(stat.isFile, true);

    const read = await readHostTextFile(filePath, access);
    assert.equal(read.text, "hello host file");

    await writeHostTextFile(filePath, "updated host file", access);
    const reread = await readHostTextFile(filePath, access);
    assert.equal(reread.text, "updated host file");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("rejects reads, stats, and writes outside allowed roots and via symlink escape", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "spirit-host-confinement-"));
  const workspaceDir = path.join(root, "workspace");
  const outsideDir = path.join(root, "outside");
  const dataDir = path.join(root, "spirit-data");
  const homeDir = path.join(root, "home");
  await mkdir(workspaceDir, { recursive: true });
  await mkdir(outsideDir, { recursive: true });
  await mkdir(path.join(dataDir, "server"), { recursive: true });
  await mkdir(path.join(dataDir, "plans"), { recursive: true });
  await mkdir(path.join(dataDir, "sessions", "s1", "tool-outputs"), { recursive: true });
  await mkdir(path.join(homeDir, ".ssh"), { recursive: true });

  const outsideFile = path.join(outsideDir, "secret.txt");
  const tokenFile = path.join(dataDir, "server", "server.token");
  const configFile = path.join(dataDir, "config.json");
  const trustFile = path.join(dataDir, "workspace-capability-trust.json");
  const sshKeyFile = path.join(homeDir, ".ssh", "id_ed25519");
  const planFile = path.join(dataDir, "plans", "plan.md");
  const toolOutputFile = path.join(dataDir, "sessions", "s1", "tool-outputs", "call.txt");
  const symlinkEscape = path.join(workspaceDir, "escape.txt");

  await writeFile(outsideFile, "outside secret", "utf8");
  await writeFile(tokenFile, "daemon-token", "utf8");
  await writeFile(configFile, "{}", "utf8");
  await writeFile(trustFile, "{}", "utf8");
  await writeFile(sshKeyFile, "PRIVATE KEY", "utf8");
  await writeFile(planFile, "# Plan", "utf8");
  await writeFile(toolOutputFile, "tool output", "utf8");
  await symlink(outsideFile, symlinkEscape);

  const access = { allowedRoots: [workspaceDir], spiritDataDir: dataDir, homeDir };

  try {
    // Out-of-workspace files and symlinks escaping the workspace are denied.
    for (const deniedPath of [
      outsideFile,
      path.join(outsideDir, "missing.txt"),
      symlinkEscape,
      tokenFile,
      configFile,
      trustFile,
      sshKeyFile,
    ]) {
      await assert.rejects(
        () => readHostTextFile(deniedPath, access),
        HostTextFileAccessDeniedError,
      );
      await assert.rejects(
        () => statHostTextFile(deniedPath, access),
        HostTextFileAccessDeniedError,
      );
      await assert.rejects(
        () => writeHostTextFile(deniedPath, "tampered", access),
        HostTextFileAccessDeniedError,
      );
    }

    // Even if homeDir itself is an allowed workspace root, ~/.ssh/* remains denied.
    await assert.rejects(
      () =>
        readHostTextFile(sshKeyFile, {
          allowedRoots: [homeDir],
          spiritDataDir: dataDir,
          homeDir,
        }),
      HostTextFileAccessDeniedError,
    );

    // Safe Spirit content subdirectories remain readable/writable as intended.
    assert.equal((await readHostTextFile(planFile, access)).text, "# Plan");
    await writeHostTextFile(planFile, "# Updated Plan", access);
    assert.equal((await readHostTextFile(planFile, access)).text, "# Updated Plan");

    // Session tool output archives are readable, but not writable via host file write.
    assert.equal((await readHostTextFile(toolOutputFile, access)).text, "tool output");
    await assert.rejects(
      () => writeHostTextFile(toolOutputFile, "tampered", access),
      HostTextFileAccessDeniedError,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("HTTP /api/host/file* routes map HostTextFileAccessDeniedError to HTTP 403", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "spirit-http-host-file-"));
  const workspaceDir = path.join(root, "workspace");
  const outsideFile = path.join(root, "secret.txt");
  await mkdir(workspaceDir, { recursive: true });
  await writeFile(outsideFile, "secret", "utf8");

  const access = { allowedRoots: [workspaceDir] };
  const handler = createDesktopHttpRequestHandler({
    host: "127.0.0.1",
    invokeHostCommand: async (command, payload) => {
      if (command === "readHostTextFile") {
        return readHostTextFile(payload.absolutePath, access);
      }
      if (command === "writeHostTextFile") {
        return writeHostTextFile(payload.request.absolutePath, payload.request.text, access);
      }
      if (command === "statHostTextFile") {
        return statHostTextFile(payload.absolutePath, access);
      }
      return {};
    },
    auth: {
      requestAccess: async () => ({
        code: "OK",
        device: { id: "dev-1", name: "Test", createdAt: "2026-01-01T00:00:00.000Z" },
      }),
    },
  });

  async function callRoute(url, body) {
    const chunks = [Buffer.from(JSON.stringify(body), "utf8")];
    const req = {
      method: "POST",
      url,
      headers: { host: "127.0.0.1:18500", authorization: "Bearer ok" },
      socket: { remoteAddress: "127.0.0.1" },
      async *[Symbol.asyncIterator]() {
        for (const chunk of chunks) yield chunk;
      },
    };
    const res = {
      statusCode: 0,
      headers: {},
      body: "",
      setHeader(name, value) {
        this.headers[name] = value;
      },
      writeHead(code, headers) {
        this.statusCode = code;
        Object.assign(this.headers, headers ?? {});
      },
      end(payload) {
        this.body = payload === undefined ? "" : String(payload);
      },
      once() {},
    };
    await handler(req, res);
    return res;
  }

  try {
    for (const [url, body] of [
      ["/api/host/file", { absolutePath: outsideFile }],
      ["/api/host/file/stat", { absolutePath: outsideFile }],
      ["/api/host/file/write", { absolutePath: outsideFile, text: "pwned" }],
    ]) {
      const res = await callRoute(url, body);
      assert.equal(res.statusCode, 403);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("readHostTextFile returns image metadata for validated gif files", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "spirit-host-binary-"));
  const filePath = path.join(dir, "anim.gif");
  const gifHeader = Buffer.from("GIF89a", "ascii");
  await writeFile(filePath, gifHeader);

  try {
    const read = await readHostTextFile(filePath, { allowedRoots: [dir] });
    assert.equal(read.image?.mimeType, "image/gif");
    assert.equal(read.binary, undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("readHostTextFile returns image metadata for validated png files", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "spirit-host-binary-"));
  const filePath = path.join(dir, "icon.png");
  const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0xff]);
  await writeFile(filePath, pngHeader);

  try {
    const read = await readHostTextFile(filePath, { allowedRoots: [dir] });
    assert.equal(read.image?.mimeType, "image/png");
    assert.equal(read.binary, undefined);
    assert.equal(read.text, "");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("readHostTextFile returns binary for image extension with invalid signature", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "spirit-host-binary-"));
  const filePath = path.join(dir, "fake.png");
  await writeFile(filePath, "not a real png", "utf8");

  try {
    const read = await readHostTextFile(filePath, { allowedRoots: [dir] });
    assert.equal(read.binary, true);
    assert.equal(read.image, undefined);
    assert.equal(read.text, "");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("readHostTextFile returns image metadata for validated ico files", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "spirit-host-binary-"));
  const filePath = path.join(dir, "favicon.ico");
  const icoHeader = Buffer.from([0x00, 0x00, 0x01, 0x00, 0x01, 0x00]);
  await writeFile(filePath, icoHeader);

  try {
    const read = await readHostTextFile(filePath, { allowedRoots: [dir] });
    assert.equal(read.image?.mimeType, "image/x-icon");
    assert.equal(read.binary, undefined);
    assert.equal(read.text, "");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("statHostTextFile returns false for missing paths inside allowed roots", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "spirit-host-missing-"));
  try {
    const stat = await statHostTextFile(path.join(dir, "spirit-missing-file.txt"), {
      allowedRoots: [dir],
    });
    assert.equal(stat.exists, false);
    assert.equal(stat.isFile, false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
