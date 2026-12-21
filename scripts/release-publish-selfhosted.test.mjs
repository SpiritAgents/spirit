import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { product } from "@spiritagent/product";
import {
  EMPTY_PAYLOAD_SHA256,
  copyObject,
  encodeS3Key,
  encodeS3PathSegment,
  publishSelfHosted,
} from "./release/publish-selfhosted.mjs";

function createAssetFixtureNames(version) {
  return [
    `${product.name}-Desktop-${version}-darwin-x64.dmg`,
    `${product.name}-Desktop-${version}-darwin-arm64.dmg`,
    `${product.name}-Desktop-${version}-win-x64.exe`,
    `${product.name}-Desktop-${version}-win-arm64.exe`,
    `${product.name}-Desktop-${version}-linux-x86_64.AppImage`,
    `${product.name}-Desktop-${version}-linux-arm64.AppImage`,
    `${product.name}-CLI-${version}-darwin-x64.tar.gz`,
    `${product.name}-CLI-${version}-darwin-arm64.tar.gz`,
    `${product.name}-CLI-${version}-windows-x64.zip`,
    `${product.name}-CLI-${version}-windows-arm64.zip`,
    `${product.name}-CLI-${version}-linux-x64.tar.gz`,
    `${product.name}-CLI-${version}-linux-arm64.tar.gz`,
  ];
}

test("encodeS3PathSegment applies strict RFC 3986 encoding for SigV4 paths", () => {
  assert.equal(encodeS3PathSegment("a!b'c(d)e*f g"), "a%21b%27c%28d%29e%2Af%20g");
  assert.equal(
    encodeS3Key("desktop/darwin/arm64/1.0.0/Spirit-darwin-arm64.dmg"),
    "desktop/darwin/arm64/1.0.0/Spirit-darwin-arm64.dmg",
  );
});

test("publishSelfHosted streams version uploads concurrently and promotes latest via server-side CopyObject", async () => {
  const inputDir = await mkdtemp(path.join(os.tmpdir(), "spirit-publish-selfhosted-"));
  const version = "2.1.0";
  const events = [];
  const objects = new Map();
  let inFlight = 0;
  let maxConcurrent = 0;

  const server = createServer(async (req, res) => {
    inFlight += 1;
    maxConcurrent = Math.max(maxConcurrent, inFlight);
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      await new Promise((r) => setTimeout(r, 15));

      const copySource = req.headers["x-amz-copy-source"];
      if (copySource) {
        assert.equal(body.length, 0, "CopyObject must send an empty body");
        assert.equal(req.headers["x-amz-content-sha256"], EMPTY_PAYLOAD_SHA256);
        assert.equal(req.headers["x-amz-metadata-directive"], "COPY");
        assert.match(String(req.headers.authorization), /x-amz-copy-source/);
        assert.match(String(req.headers.authorization), /x-amz-metadata-directive/);
        const src = objects.get(String(copySource));
        assert.ok(src, `source must already exist before CopyObject: ${copySource}`);
        objects.set(req.url, { ...src });
        events.push({ type: "copy", dest: req.url, source: String(copySource) });
        res.writeHead(200, { "Content-Type": "application/xml" });
        res.end('<CopyObjectResult><ETag>"ok"</ETag></CopyObjectResult>');
      } else {
        const expectedHash = createHash("sha256").update(body).digest("hex");
        assert.equal(req.headers["x-amz-content-sha256"], expectedHash);
        assert.equal(req.headers["content-type"], "application/octet-stream");
        assert.equal(Number(req.headers["content-length"]), body.length);
        objects.set(req.url, { sha: expectedHash, size: body.length, contentType: req.headers["content-type"] });
        events.push({ type: "put", dest: req.url });
        res.writeHead(200);
        res.end();
      }
    } finally {
      inFlight -= 1;
    }
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const endpointOrigin = `http://127.0.0.1:${address.port}`;

  try {
    await Promise.all(
      createAssetFixtureNames(version).map((name, idx) =>
        writeFile(path.join(inputDir, name), Buffer.from(`payload-${idx}-${name}`)),
      ),
    );

    const result = await publishSelfHosted({
      inputDir,
      version,
      accountId: "test-acct",
      accessKeyId: "test-key",
      secretAccessKey: "test-secret",
      bucketName: "spirit-releases",
      uploadConcurrency: 4,
      copyConcurrency: 4,
      endpointOrigin,
    });

    assert.deepEqual(result, { uploaded: 12, copied: 12, prerelease: false });
    assert.ok(maxConcurrent > 1, `expected concurrent requests, observed maxConcurrent=${maxConcurrent}`);
    assert.equal(objects.size, 24);

    // Two-phase invariant: every version PUT completes before any latest CopyObject begins.
    const lastPutIndex = events.map((e) => e.type).lastIndexOf("put");
    const firstCopyIndex = events.findIndex((e) => e.type === "copy");
    assert.equal(lastPutIndex, 11);
    assert.equal(firstCopyIndex, 12);

    // Every latest alias matches its versioned object hash and content-type.
    for (const ev of events.filter((e) => e.type === "copy")) {
      assert.deepEqual(objects.get(ev.dest), objects.get(ev.source));
    }
  } finally {
    server.close();
    server.closeIdleConnections();
    await rm(inputDir, { recursive: true, force: true });
  }
});

test("publishSelfHosted skips latest copies for prerelease versions", async () => {
  const inputDir = await mkdtemp(path.join(os.tmpdir(), "spirit-publish-prerelease-"));
  const version = "2.1.0-beta.1";
  let copyCalls = 0;
  let putCalls = 0;

  const server = createServer(async (req, res) => {
    for await (const _chunk of req) {
      // drain
    }
    if (req.headers["x-amz-copy-source"]) copyCalls += 1;
    else putCalls += 1;
    res.writeHead(200);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();

  try {
    await Promise.all(
      createAssetFixtureNames(version).map((name) => writeFile(path.join(inputDir, name), "beta")),
    );
    const result = await publishSelfHosted({
      inputDir,
      version,
      accountId: "test-acct",
      accessKeyId: "test-key",
      secretAccessKey: "test-secret",
      bucketName: "spirit-releases",
      endpointOrigin: `http://127.0.0.1:${address.port}`,
    });
    assert.deepEqual(result, { uploaded: 12, copied: 0, prerelease: true });
    assert.equal(putCalls, 12);
    assert.equal(copyCalls, 0);
  } finally {
    server.close();
    server.closeIdleConnections();
    await rm(inputDir, { recursive: true, force: true });
  }
});

test("copyObject rejects HTTP 200 responses carrying an S3 XML <Error> payload", async () => {
  const server = createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "application/xml" });
    res.end("<Error><Code>InternalError</Code><Message>Copy failed mid-stream</Message></Error>");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();

  try {
    await assert.rejects(
      () =>
        copyObject({
          accountId: "test-acct",
          bucketName: "spirit-releases",
          accessKeyId: "test-key",
          secretAccessKey: "test-secret",
          sourceKey: "desktop/darwin/arm64/1.0.0/Spirit-darwin-arm64.dmg",
          destinationKey: "desktop/darwin/arm64/latest/Spirit-darwin-arm64.dmg",
          endpointOrigin: `http://127.0.0.1:${address.port}`,
        }),
      /CopyObject failed.*InternalError/,
    );
  } finally {
    server.close();
    server.closeIdleConnections();
  }
});

test("publishSelfHosted stops dispatching remaining workers after a failure", async () => {
  const inputDir = await mkdtemp(path.join(os.tmpdir(), "spirit-publish-failfast-"));
  const version = "2.2.0";
  let requestCount = 0;

  const server = createServer(async (req, res) => {
    const reqNum = ++requestCount;
    for await (const _chunk of req) {
      // drain
    }
    await new Promise((r) => setTimeout(r, 20));
    if (reqNum === 1) {
      res.writeHead(500);
      res.end("boom");
      return;
    }
    res.writeHead(200);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();

  try {
    await Promise.all(
      createAssetFixtureNames(version).map((name) => writeFile(path.join(inputDir, name), "data")),
    );
    await assert.rejects(
      () =>
        publishSelfHosted({
          inputDir,
          version,
          accountId: "test-acct",
          accessKeyId: "test-key",
          secretAccessKey: "test-secret",
          bucketName: "spirit-releases",
          uploadConcurrency: 2,
          endpointOrigin: `http://127.0.0.1:${address.port}`,
        }),
      /Upload failed.*HTTP 500/,
    );
    await new Promise((r) => setTimeout(r, 60));
    assert.ok(
      requestCount <= 3,
      `expected worker pool to stop claiming remaining items after failure, got ${requestCount} requests`,
    );
  } finally {
    server.close();
    server.closeIdleConnections();
    await rm(inputDir, { recursive: true, force: true });
  }
});
