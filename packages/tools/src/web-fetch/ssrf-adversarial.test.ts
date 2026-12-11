import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import { NodeHostToolService } from "../tools.js";
import {
  WEB_FETCH_MAX_IMAGE_BYTES,
  WEB_FETCH_MAX_REDIRECTS,
  WEB_FETCH_MAX_TEXT_BYTES,
} from "./constants.js";
import {
  fetchValidatedWebResponse,
  readResponseBodyWithLimit,
  type WebFetchDnsLookup,
} from "./ssrf-guard.js";

interface EphemeralHttpServer {
  port: number;
  baseUrl: string;
  close: () => Promise<void>;
}

async function startLoopbackServer(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<EphemeralHttpServer> {
  const server: Server = createServer(handler);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  const address = server.address() as AddressInfo;
  const port = address.port;
  return {
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}

/**
 * Offline test fetch adapter: routes requests addressed to `publicHost` to an ephemeral local
 * loopback server using real `globalThis.fetch`, while rejecting any unexpected host so tests
 * can never reach external networks.
 */
function createOfflinePublicRouteFetch(
  publicHost: string,
  targetOrigin: string,
  onFetch?: (requestedUrl: string) => void,
): typeof fetch {
  const realFetch = globalThis.fetch;
  return (async (input, init) => {
    const requestedUrl =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    onFetch?.(requestedUrl);
    const parsed = new URL(requestedUrl);
    if (parsed.hostname !== publicHost) {
      throw new Error(`Unexpected outbound fetch target in offline test: ${requestedUrl}`);
    }
    const routedUrl = `${targetOrigin}${parsed.pathname}${parsed.search}`;
    return await realFetch(routedUrl, init);
  }) as typeof fetch;
}

const publicLookup: WebFetchDnsLookup = async () => [{ address: "93.184.216.34", family: 4 }];

test("adversarial SSRF: direct loopback, obfuscated IPv4, IPv6-mapped, and metadata targets never hit loopback server", async () => {
  let secretHits = 0;
  const secretServer = await startLoopbackServer((_req, res) => {
    secretHits += 1;
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("TOP_SECRET_INTERNAL_PAYLOAD");
  });

  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-ssrf-direct-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");

  try {
    await mkdir(spiritDataDir, { recursive: true });
    const service = new NodeHostToolService(
      { workspaceRoot, spiritDataDir },
      {
        webFetchLookup: async (hostname) => {
          if (hostname === "rebind-local.example") {
            return [{ address: "127.0.0.1", family: 4 }];
          }
          if (hostname === "dual-stack-sneaky.example") {
            return [
              { address: "93.184.216.34", family: 4 },
              { address: "::ffff:127.0.0.1", family: 6 },
            ];
          }
          if (hostname === "link-local-v6.example") {
            return [{ address: "fe80::1%en0", family: 6 }];
          }
          return [{ address: "93.184.216.34", family: 4 }];
        },
      },
    );

    const { port } = secretServer;
    const blockedUrls = [
      `http://127.0.0.1:${port}/secret`,
      `http://127.0.0.1.:${port}/secret`,
      `http://localhost:${port}/secret`,
      `http://LOCALHOST.:${port}/secret`,
      `http://sub.localhost:${port}/secret`,
      `http://127.1:${port}/secret`,
      `http://2130706433:${port}/secret`,
      `http://0x7f000001:${port}/secret`,
      `http://0177.0.0.1:${port}/secret`,
      `http://0x7f.0.0.1:${port}/secret`,
      `http://0.0.0.0:${port}/secret`,
      `http://[::1]:${port}/secret`,
      `http://[::ffff:127.0.0.1]:${port}/secret`,
      `http://[::ffff:7f00:1]:${port}/secret`,
      `http://[::ffff:0:127.0.0.1]:${port}/secret`,
      `http://[::127.0.0.1]:${port}/secret`,
      `http://[64:ff9b::127.0.0.1]:${port}/secret`,
      `http://[2002:7f00:0001::]:${port}/secret`,
      `http://rebind-local.example:${port}/secret`,
      `http://dual-stack-sneaky.example:${port}/secret`,
      `http://link-local-v6.example:${port}/secret`,
      "http://169.254.169.254/latest/meta-data/iam/security-credentials/",
      "http://[::ffff:169.254.169.254]/latest/meta-data/",
      "http://metadata.google.internal/computeMetadata/v1/",
      "http://metadata.goog/computeMetadata/v1/",
      "http://instance-data/latest/meta-data/",
    ];

    for (const url of blockedUrls) {
      await assert.rejects(
        () => service.execute({ name: "web_fetch", url }),
        /blocked/u,
        `expected SSRF target to be blocked: ${url}`,
      );
    }

    assert.equal(secretHits, 0, "loopback secret server must receive zero requests");
  } finally {
    await secretServer.close();
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("adversarial redirects: 301/302/303/307/308, protocol-relative, scheme downgrade, credentials, DNS rebinding, and loops are blocked", async () => {
  let secretHits = 0;
  const secretServer = await startLoopbackServer((_req, res) => {
    secretHits += 1;
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("SECRET_AFTER_REDIRECT");
  });

  const redirectorServer = await startLoopbackServer((req, res) => {
    const pathname = req.url ?? "/";
    if (pathname.startsWith("/status/")) {
      const code = Number.parseInt(pathname.slice("/status/".length), 10);
      res.writeHead(code, { location: `http://127.0.0.1:${secretServer.port}/secret` });
      res.end();
      return;
    }
    if (pathname === "/proto-relative") {
      res.writeHead(302, { location: `//127.0.0.1:${secretServer.port}/secret` });
      res.end();
      return;
    }
    if (pathname === "/to-file") {
      res.writeHead(302, { location: "file:///etc/passwd" });
      res.end();
      return;
    }
    if (pathname === "/to-creds") {
      res.writeHead(302, { location: "http://admin:secret@public.example/final" });
      res.end();
      return;
    }
    if (pathname === "/rebind-hop") {
      res.writeHead(302, { location: "/rebound" });
      res.end();
      return;
    }
    if (pathname === "/loop") {
      res.writeHead(302, { location: "/loop" });
      res.end();
      return;
    }
    if (pathname === "/chain/0") {
      res.writeHead(301, { location: "/chain/1" });
      res.end();
      return;
    }
    if (pathname === "/chain/1") {
      res.writeHead(307, { location: "/chain/2" });
      res.end();
      return;
    }
    if (pathname === "/chain/2") {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("SAFE_CHAIN_OK");
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });

  try {
    const fetchedTargets: string[] = [];
    const offlineFetch = createOfflinePublicRouteFetch(
      "public.example",
      redirectorServer.baseUrl,
      (url) => fetchedTargets.push(url),
    );

    // Every redirect status code to 127.0.0.1 is blocked before hop 2
    for (const code of [301, 302, 303, 307, 308]) {
      await assert.rejects(
        () =>
          fetchValidatedWebResponse(`http://public.example/status/${code}`, {
            lookup: publicLookup,
            fetchImpl: offlineFetch,
          }),
        /non-public IP address/u,
      );
    }

    // Protocol-relative redirect to loopback
    await assert.rejects(
      () =>
        fetchValidatedWebResponse("http://public.example/proto-relative", {
          lookup: publicLookup,
          fetchImpl: offlineFetch,
        }),
      /non-public IP address/u,
    );

    // Redirect to non-http scheme
    await assert.rejects(
      () =>
        fetchValidatedWebResponse("http://public.example/to-file", {
          lookup: publicLookup,
          fetchImpl: offlineFetch,
        }),
      /only supports http\/https/u,
    );

    // Redirect injecting credentials
    await assert.rejects(
      () =>
        fetchValidatedWebResponse("http://public.example/to-creds", {
          lookup: publicLookup,
          fetchImpl: offlineFetch,
        }),
      /embedded credentials/u,
    );

    // DNS rebinding on second hop: hop 1 resolves public, hop 2 resolves to 127.0.0.1
    let lookupCalls = 0;
    const rebindingLookup: WebFetchDnsLookup = async () => {
      lookupCalls += 1;
      if (lookupCalls === 1) {
        return [{ address: "93.184.216.34", family: 4 }];
      }
      return [{ address: "127.0.0.1", family: 4 }];
    };
    await assert.rejects(
      () =>
        fetchValidatedWebResponse("http://public.example/rebind-hop", {
          lookup: rebindingLookup,
          fetchImpl: offlineFetch,
        }),
      /resolving to non-public IP address/u,
    );
    assert.equal(lookupCalls, 2);

    // Infinite redirect loop stops at WEB_FETCH_MAX_REDIRECTS
    fetchedTargets.length = 0;
    await assert.rejects(
      () =>
        fetchValidatedWebResponse("http://public.example/loop", {
          lookup: publicLookup,
          fetchImpl: offlineFetch,
        }),
      /exceeded maximum redirect limit/u,
    );
    assert.equal(fetchedTargets.length, WEB_FETCH_MAX_REDIRECTS + 1);

    // Valid multi-hop redirect chain succeeds over real HTTP
    const ok = await fetchValidatedWebResponse("http://public.example/chain/0", {
      lookup: publicLookup,
      fetchImpl: offlineFetch,
    });
    assert.equal(ok.finalUrl, "http://public.example/chain/2");
    const body = new TextDecoder().decode(await readResponseBodyWithLimit(ok.response, 1024));
    assert.equal(body, "SAFE_CHAIN_OK");

    assert.equal(secretHits, 0, "secret loopback endpoint must never be reached via redirects");
  } finally {
    await redirectorServer.close();
    await secretServer.close();
  }
});

test("adversarial DoS: streaming chunked text bomb exceeding 5 MiB aborts early without buffering full payload", async () => {
  let bytesWrittenByServer = 0;
  const totalAttemptedBytes = 24 * 1024 * 1024;
  const chunkSize = 64 * 1024;
  const chunk = Buffer.alloc(chunkSize, 0x61);

  const bombServer = await startLoopbackServer((req, res) => {
    if (req.url === "/declared-huge") {
      res.writeHead(200, {
        "content-type": "text/plain",
        "content-length": String(50 * 1024 * 1024),
      });
      res.flushHeaders();
      return;
    }

    if (req.url === "/chunked-bomb") {
      // Chunked transfer encoding with no Content-Length, attempting to stream 24 MiB.
      res.writeHead(200, { "content-type": "text/plain" });
      let remaining = totalAttemptedBytes;
      let stopped = false;

      const stop = () => {
        stopped = true;
      };
      req.on("close", stop);
      res.on("close", stop);
      res.on("error", stop);

      const pump = () => {
        if (stopped) {
          return;
        }
        while (remaining > 0) {
          if (res.destroyed || req.destroyed) {
            return;
          }
          const toWrite = remaining >= chunkSize ? chunk : chunk.subarray(0, remaining);
          remaining -= toWrite.length;
          bytesWrittenByServer += toWrite.length;
          if (!res.write(toWrite)) {
            res.once("drain", pump);
            return;
          }
        }
        if (!res.destroyed) {
          res.end();
        }
      };
      pump();
      return;
    }

    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(
      "<!DOCTYPE html><html><head><title>Safe Page</title></head><body><h1>Hello</h1></body></html>",
    );
  });

  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-webfetch-dos-text-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");

  try {
    await mkdir(spiritDataDir, { recursive: true });

    const service = new NodeHostToolService(
      { workspaceRoot, spiritDataDir },
      {
        webFetchLookup: publicLookup,
        webFetchImpl: createOfflinePublicRouteFetch("public.example", bombServer.baseUrl),
      },
    );

    // 1. Declared oversized Content-Length fails immediately
    await assert.rejects(
      () =>
        service.execute({
          name: "web_fetch",
          url: "http://public.example/declared-huge",
        }),
      /exceeds maximum limit/u,
    );

    // 2. Chunked 24 MiB text stream aborts well before full payload is sent
    await assert.rejects(
      () =>
        service.execute({
          name: "web_fetch",
          url: "http://public.example/chunked-bomb",
        }),
      /exceeds maximum limit/u,
    );
    assert.ok(
      bytesWrittenByServer < totalAttemptedBytes,
      `expected server stream to terminate early; wrote ${bytesWrittenByServer} / ${totalAttemptedBytes} bytes`,
    );
    assert.ok(WEB_FETCH_MAX_TEXT_BYTES === 5 * 1024 * 1024, "expected 5 MiB text cap constant");

    // 3. Normal HTML page still works end-to-end
    const okOutput = await service.execute({
      name: "web_fetch",
      url: "http://public.example/ok",
    });
    assert.ok(typeof okOutput !== "string");
    const parsed = JSON.parse(okOutput.summaryText) as {
      kind: string;
      title: string;
      content: string;
    };
    assert.equal(parsed.kind, "page");
    assert.equal(parsed.title, "Safe Page");
    assert.match(parsed.content, /Hello/u);
  } finally {
    await bombServer.close();
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("adversarial DoS: oversized remote image response is rejected before persisting to disk", async () => {
  const oversizedImageBytes = WEB_FETCH_MAX_IMAGE_BYTES + 2 * 1024 * 1024;
  const chunkSize = 64 * 1024;
  const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const fillerChunk = Buffer.alloc(chunkSize, 0x00);

  const imageServer = await startLoopbackServer((req, res) => {
    res.writeHead(200, { "content-type": "image/png" });
    let remaining = oversizedImageBytes;
    let first = true;
    let stopped = false;

    const stop = () => {
      stopped = true;
    };
    req.on("close", stop);
    res.on("close", stop);
    res.on("error", stop);

    const pump = () => {
      if (stopped) {
        return;
      }
      while (remaining > 0) {
        if (res.destroyed || req.destroyed) {
          return;
        }
        let slice: Buffer;
        if (first) {
          first = false;
          slice = pngHeader;
        } else {
          slice = remaining >= chunkSize ? fillerChunk : fillerChunk.subarray(0, remaining);
        }
        remaining -= slice.length;
        if (!res.write(slice)) {
          res.once("drain", pump);
          return;
        }
      }
      if (!res.destroyed) {
        res.end();
      }
    };
    pump();
  });

  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-webfetch-dos-image-"));
  const spiritDataDir = join(workspaceRoot, ".spirit-data");

  try {
    await mkdir(spiritDataDir, { recursive: true });

    const service = new NodeHostToolService(
      { workspaceRoot, spiritDataDir },
      {
        getModelCompatibilityProfile: () => ({
          hasExplicitCapabilities: true,
          capabilities: { imageInput: true },
        }),
        webFetchLookup: publicLookup,
        webFetchImpl: createOfflinePublicRouteFetch("public.example", imageServer.baseUrl),
      },
    );

    await assert.rejects(
      () =>
        service.execute({
          name: "web_fetch",
          url: "http://public.example/huge.png",
        }),
      /exceeds maximum limit/u,
    );

    const cacheEntries = await readdir(join(spiritDataDir, "tool-web-fetch-images")).catch(
      () => [],
    );
    assert.deepEqual(cacheEntries, [], "oversized image must not be persisted to cache");
  } finally {
    await imageServer.close();
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});
