import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { brotliCompressSync, gzipSync } from "node:zlib";

import { afterEach, test } from "vitest";

import { isPublicLinkPreviewAddress } from "@spiritagent/api/link-preview";
import { fetchLinkPreviewDocument } from "./link-preview.js";

const servers: Server[] = [];

async function fixture(
  handler: (request: IncomingMessage, response: ServerResponse) => void,
): Promise<string> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  return `http://127.0.0.1:${address.port}`;
}

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(async (server) => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }),
  );
});

test("reads only the document head from a loopback fixture by default", async () => {
  const origin = await fixture((_request, response) => {
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    response.end("<html><head><title>Fixture</title></head><body>ignored</body></html>");
  });
  const document = await fetchLinkPreviewDocument(`${origin}/page#section`);
  assert.equal(document.url, `${origin}/page`);
  assert.equal(document.finalUrl, `${origin}/page`);
  assert.equal(document.headHtml, "<html><head><title>Fixture</title></head>");
});

test("resolves same-origin redirects and reports the final URL", async () => {
  const origin = await fixture((request, response) => {
    if (request.url === "/start") {
      response.writeHead(302, { Location: "/final" });
      response.end();
      return;
    }
    response.writeHead(200, { "Content-Type": "application/xhtml+xml" });
    response.end("<head><title>Final</title></head>");
  });
  const document = await fetchLinkPreviewDocument(`${origin}/start`);
  assert.equal(document.finalUrl, `${origin}/final`);
  assert.equal(document.headHtml, "<head><title>Final</title></head>");
});

test("resolves hostnames when Node requests all candidate addresses", async () => {
  const origin = await fixture((_request, response) => {
    response.writeHead(200, { "Content-Type": "text/html" });
    response.end("<head><title>Hostname</title></head>");
  });
  const url = new URL(origin);
  url.hostname = "localhost";
  const document = await fetchLinkPreviewDocument(url.toString());
  assert.equal(document.headHtml, "<head><title>Hostname</title></head>");
});

test("rejects private targets and credentials without reaching the fixture", async () => {
  let requests = 0;
  const origin = await fixture((_request, response) => {
    requests += 1;
    response.end("ok");
  });
  const port = new URL(origin).port;
  for (const url of [
    "http://10.0.0.1/",
    "http://192.168.1.20/",
    "http://[fe80::1]/",
    "http://[::ffff:169.254.169.254]/",
    `http://user:secret@127.0.0.1:${port}/`,
  ]) {
    await assert.rejects(fetchLinkPreviewDocument(url));
  }
  assert.equal(requests, 0);
});

test("blocks redirects from a loopback page to a different origin", async () => {
  const target = await fixture((_request, response) => {
    response.writeHead(200, { "Content-Type": "text/html" });
    response.end("<head><title>Other origin</title></head>");
  });
  const origin = await fixture((_request, response) => {
    response.writeHead(302, { Location: target });
    response.end();
  });
  await assert.rejects(fetchLinkPreviewDocument(origin), /not a public address/);
});

test("rejects non-HTML responses", async () => {
  const origin = await fixture((_request, response) => {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end("{}");
  });
  await assert.rejects(
    fetchLinkPreviewDocument(origin, { allowPrivateNetwork: true }),
    /not an HTML document/,
  );
});

test("aborts non-HTML response streams instead of draining them", async () => {
  let closed = false;
  let chunks = 0;
  const origin = await fixture((_request, response) => {
    response.writeHead(200, { "Content-Type": "application/octet-stream" });
    const timer = setInterval(() => {
      chunks += 1;
      response.write(Buffer.alloc(16_000));
    }, 1);
    response.on("close", () => {
      closed = true;
      clearInterval(timer);
    });
  });
  await assert.rejects(fetchLinkPreviewDocument(origin), /not an HTML document/);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(closed, true);
  assert.ok(chunks < 100, `response streamed ${chunks} chunks before abort`);
});

test("enforces the document size limit", async () => {
  const origin = await fixture((_request, response) => {
    response.writeHead(200, { "Content-Type": "text/html" });
    response.end("<head><title>This title exceeds the test limit</title></head>");
  });
  await assert.rejects(
    fetchLinkPreviewDocument(origin, { allowPrivateNetwork: true, maxBytes: 16 }),
    /size limit/,
  );
});

test("aborts requests that exceed the deadline", async () => {
  const origin = await fixture(() => {});
  await assert.rejects(
    fetchLinkPreviewDocument(origin, { allowPrivateNetwork: true, timeoutMs: 20 }),
    /timed out|aborted/i,
  );
});

test("decompresses gzip and brotli HTML responses", async () => {
  const html =
    "<!doctype html><html><head><title>Compressed</title></head><body>body</body></html>";
  let seenAcceptEncoding = "";
  const origin = await fixture((request, response) => {
    seenAcceptEncoding = String(request.headers["accept-encoding"] ?? "");
    if (request.url === "/gzip") {
      response.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Encoding": "gzip",
      });
      response.end(gzipSync(Buffer.from(html, "utf8")));
      return;
    }
    response.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Encoding": "br",
    });
    response.end(brotliCompressSync(Buffer.from(html, "utf8")));
  });

  const gzipDoc = await fetchLinkPreviewDocument(`${origin}/gzip`);
  assert.match(seenAcceptEncoding, /\bgzip\b/);
  assert.match(seenAcceptEncoding, /\bbr\b/);
  assert.equal(gzipDoc.headHtml, "<!doctype html><html><head><title>Compressed</title></head>");

  const brDoc = await fetchLinkPreviewDocument(`${origin}/br`);
  assert.equal(brDoc.headHtml, "<!doctype html><html><head><title>Compressed</title></head>");
});

test("aborts streaming immediately on </head> split across chunk boundaries even when total body exceeds maxBytes", async () => {
  let chunksWritten = 0;
  let serverClosed = false;
  const origin = await fixture((_request, response) => {
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    const headChunks = [
      "<!doctype html><html><head><title>Split ",
      "Boundary</title></he",
      "ad   ",
      "><body>",
    ];
    let idx = 0;
    const timer = setInterval(() => {
      if (response.destroyed || response.writableEnded) {
        clearInterval(timer);
        return;
      }
      chunksWritten += 1;
      if (idx < headChunks.length) {
        response.write(headChunks[idx]!);
        idx += 1;
      } else {
        response.write("b".repeat(16 * 1024));
      }
    }, 2);
    response.on("close", () => {
      serverClosed = true;
      clearInterval(timer);
    });
  });

  const doc = await fetchLinkPreviewDocument(origin, { maxBytes: 1024 });
  assert.equal(doc.headHtml, "<!doctype html><html><head><title>Split Boundary</title></head   >");
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(serverClosed, true);
  assert.ok(chunksWritten < 15, `expected early abort, wrote ${chunksWritten} chunks`);
});

test("rejects gzip decompression bombs and unsupported or chained encodings", async () => {
  // 2MB of zeros compresses to ~2KB on the wire but expands far past maxBytes.
  const bomb = gzipSync(Buffer.alloc(2 * 1024 * 1024, 0x61));
  const origin = await fixture((request, response) => {
    if (request.url === "/bomb") {
      response.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Encoding": "gzip",
      });
      response.end(bomb);
      return;
    }
    response.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Encoding": request.url === "/chained" ? "gzip, gzip" : "deflate",
    });
    response.end(bomb);
  });

  await assert.rejects(
    fetchLinkPreviewDocument(`${origin}/bomb`, { maxBytes: 16 * 1024 }),
    /size limit/,
  );
  await assert.rejects(
    fetchLinkPreviewDocument(`${origin}/chained`),
    /unsupported content encoding/i,
  );
  await assert.rejects(
    fetchLinkPreviewDocument(`${origin}/deflate`),
    /unsupported content encoding/i,
  );
});

test("destroys response stream immediately on unsupported Content-Encoding", async () => {
  let closed = false;
  let chunks = 0;
  const origin = await fixture((_request, response) => {
    response.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Encoding": "deflate",
    });
    const timer = setInterval(() => {
      chunks += 1;
      response.write(Buffer.alloc(16_000));
    }, 2);
    response.on("close", () => {
      closed = true;
      clearInterval(timer);
    });
  });

  await assert.rejects(fetchLinkPreviewDocument(origin), /unsupported content encoding/i);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(closed, true);
  assert.ok(chunks < 20, `expected early abort on unsupported encoding, wrote ${chunks} chunks`);
});

test("classifies public and special-use IP addresses", () => {
  assert.equal(isPublicLinkPreviewAddress("8.8.8.8"), true);
  assert.equal(isPublicLinkPreviewAddress("2606:4700:4700::1111"), true);
  for (const address of [
    "0.0.0.0",
    "10.0.0.1",
    "100.64.0.1",
    "127.0.0.1",
    "169.254.0.1",
    "172.16.0.1",
    "192.168.0.1",
    "198.18.0.1",
    "203.0.113.1",
    "::1",
    "::ffff:127.0.0.1",
    "fc00::1",
    "fe80::1",
    "2001:db8::1",
    "2002::1",
  ]) {
    assert.equal(isPublicLinkPreviewAddress(address), false, address);
  }
});
