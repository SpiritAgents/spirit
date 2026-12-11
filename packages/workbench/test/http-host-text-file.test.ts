import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "vitest";

import { createDesktopHttpRequestHandler } from "@spiritagent/http/http-host";
import {
  readHostTextFile,
  statHostTextFile,
  writeHostTextFile,
} from "@spiritagent/workspace/host-text-file";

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
      const args = payload as Record<string, unknown>;
      if (command === "readHostTextFile") {
        return readHostTextFile(args.absolutePath as string, access);
      }
      if (command === "writeHostTextFile") {
        const request = args.request as { absolutePath: string; text: string };
        return writeHostTextFile(request.absolutePath, request.text, access);
      }
      if (command === "statHostTextFile") {
        return statHostTextFile(args.absolutePath as string, access);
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

  async function callRoute(url: string, body: Record<string, unknown>) {
    const chunks = [Buffer.from(JSON.stringify(body), "utf8")];
    const req = {
      method: "POST",
      url,
      headers: { host: "127.0.0.1:18500", authorization: "Bearer ok" },
      socket: { remoteAddress: "127.0.0.1" },
      async *[Symbol.asyncIterator]() {
        for (const chunk of chunks) yield chunk;
      },
    } as unknown as IncomingMessage;
    const res = {
      statusCode: 0,
      headers: {} as Record<string, unknown>,
      body: "",
      setHeader(name: string, value: unknown) {
        this.headers[name] = value;
      },
      writeHead(code: number, headers?: Record<string, unknown>) {
        this.statusCode = code;
        Object.assign(this.headers, headers ?? {});
      },
      end(payload?: unknown) {
        this.body = payload === undefined ? "" : String(payload);
      },
      once() {},
    };
    await handler(req, res as unknown as ServerResponse);
    return res;
  }

  try {
    for (const [url, body] of [
      ["/api/host/file", { absolutePath: outsideFile }],
      ["/api/host/file/stat", { absolutePath: outsideFile }],
      ["/api/host/file/write", { absolutePath: outsideFile, text: "pwned" }],
    ] as const) {
      const res = await callRoute(url, body);
      assert.equal(res.statusCode, 403);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
