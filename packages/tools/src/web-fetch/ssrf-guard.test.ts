import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";
import { test } from "vitest";
import { WEB_FETCH_MAX_REDIRECTS } from "./constants.js";
import {
  fetchValidatedWebResponse,
  fetchWithPinnedAddresses,
  isPublicIpAddress,
  readResponseBodyWithLimit,
  validateWebFetchTarget,
  type WebFetchDnsLookup,
} from "./ssrf-guard.js";

const publicLookup: WebFetchDnsLookup = async () => [{ address: "93.184.216.34", family: 4 }];

test("isPublicIpAddress rejects all non-public IPv4 ranges and allows public IPv4 addresses", () => {
  const nonPublicIpv4 = [
    "0.0.0.0",
    "0.255.255.255",
    "10.0.0.1",
    "10.255.255.254",
    "100.64.0.1",
    "100.127.255.254",
    "127.0.0.1",
    "127.255.255.254",
    "169.254.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "172.31.255.254",
    "192.0.0.1",
    "192.0.2.1",
    "192.168.0.1",
    "192.168.255.254",
    "198.18.0.1",
    "198.19.255.254",
    "198.51.100.1",
    "203.0.113.1",
    "224.0.0.1",
    "239.255.255.255",
    "240.0.0.1",
    "255.255.255.255",
  ];

  for (const ip of nonPublicIpv4) {
    assert.equal(isPublicIpAddress(ip), false, `expected ${ip} to be rejected`);
  }

  const publicIpv4 = [
    "1.1.1.1",
    "8.8.8.8",
    "93.184.216.34",
    "100.63.255.255",
    "100.128.0.1",
    "172.15.255.255",
    "172.32.0.1",
    "192.0.1.1",
    "198.17.255.255",
    "198.20.0.1",
    "223.255.255.254",
  ];

  for (const ip of publicIpv4) {
    assert.equal(isPublicIpAddress(ip), true, `expected ${ip} to be allowed`);
  }
});

test("isPublicIpAddress rejects malformed and non-canonical IP strings", () => {
  const invalidInputs = [
    "",
    " 93.184.216.34",
    "93.184.216.34 ",
    "0177.0.0.1",
    "127.1",
    "2130706433",
    "256.1.1.1",
    "1.2.3",
    "1.2.3.4.5",
    "example.com",
    ":::",
    "1::2::3",
    ":1:2:3:4:5:6:7",
    "1:2:3:4:5:6:7:",
    "1:2:3:4:5:6:7:8::",
    "fe80::1%",
    "::ffff:999.0.0.1",
    "127.0.0.1::",
    "::127.0.0.1:0",
    "00001::1",
  ];

  for (const input of invalidInputs) {
    assert.equal(isPublicIpAddress(input), false, `expected invalid input ${input} to be rejected`);
  }
});

test("isPublicIpAddress rejects non-public IPv6 ranges and embedded non-public IPv4 forms", () => {
  const nonPublicIpv6 = [
    "::",
    "::1",
    "0:0:0:0:0:0:0:1",
    "fc00::1",
    "fd12:3456:789a::1",
    "fe80::1",
    "fe80::1%en0",
    "FE80::1%eth0",
    "febf::1",
    "fec0::1",
    "ff02::1",
    "100::1",
    "2001:db8::1",
    "2001:0DB8::1",
    "2001::1",
    "2001:0000:4136:e378:8000:63bf:3fff:fdd2",
    // IPv4-mapped ::ffff:0:0/96
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "::FFFF:169.254.169.254",
    "::ffff:10.0.0.1",
    "::ffff:0.0.0.0",
    "0:0:0:0:0:ffff:192.168.1.1",
    // IPv4-translated ::ffff:0:0:0/96
    "::ffff:0:127.0.0.1",
    "::ffff:0:169.254.169.254",
    "::ffff:0:7f00:1",
    // IPv4-compatible ::/96
    "::127.0.0.1",
    "::169.254.169.254",
    "::7f00:1",
    "::0.0.0.2",
    // NAT64 64:ff9b::/96 and 64:ff9b:1::/48
    "64:ff9b::127.0.0.1",
    "64:ff9b::169.254.169.254",
    "64:ff9b::7f00:1",
    "64:ff9b:1::127.0.0.1",
    "64:ff9b:1::93.184.216.34",
    // 6to4 2002::/16
    "2002:7f00:0001::",
    "2002:a9fe:a9fe::1",
    "2002:0a00:0001::",
    "2002:c0a8:0101::",
    // Zone IDs on global addresses (RFC 4007 interface-scoped)
    "2606:2800:220:1::1%en0",
    "2001:4860:4860::8888%eth0",
    "2606:2800:220:1::1%1",
    // Non-global prefixes outside 2000::/3
    "5f00::1",
    "fe00::1",
    "fe7f::1",
    "4000::1",
    "1fff:ffff::1",
    "8000::1",
    "c000::1",
    // Reserved/special-use prefixes within 2000::/3
    "2001:2::1",
    "2001:10::1",
    "2001:1f:ffff::1",
    "2001:20::1",
    "2001:2f:ffff::1",
    "3fff::1",
    "3fff:0fff:ffff::1",
    // ISATAP (RFC 5214) embedding non-public IPv4
    "2001:db9::5efe:169.254.169.254",
    "2001:db9::200:5efe:10.0.0.1",
    "2001:db9::5efe:7f00:1",
    "2002:5db8:d822::5efe:127.0.0.1",
  ];

  for (const ip of nonPublicIpv6) {
    assert.equal(isPublicIpAddress(ip), false, `expected ${ip} to be rejected`);
  }

  const publicIpv6 = [
    "2606:2800:220:1:248:1893:25c8:1946",
    "2001:4860:4860::8888",
    "2606:4700:4700::1111",
    "2001:2:1::1",
    "2001:30::1",
    "3fff:1000::1",
    "2001:db9::5efe:93.184.216.34",
    "2001:db9::200:5efe:93.184.216.34",
    "2001:db9::1:5efe:127.0.0.1",
    "::ffff:93.184.216.34",
    "::ffff:5db8:d822",
    "::ffff:0:93.184.216.34",
    "::93.184.216.34",
    "64:ff9b::93.184.216.34",
    "2002:5db8:d822::1",
  ];

  for (const ip of publicIpv6) {
    assert.equal(isPublicIpAddress(ip), true, `expected ${ip} to be allowed`);
  }
});

test("validateWebFetchTarget allows public URLs and rejects unsafe schemes, credentials, hostnames, and DNS results", async () => {
  const validDomain = await validateWebFetchTarget("  https://example.com/docs  ", publicLookup);
  assert.equal(validDomain.toString(), "https://example.com/docs");

  const validIp = await validateWebFetchTarget("http://93.184.216.34/page", async () => {
    throw new Error("DNS lookup should not run for IP literals");
  });
  assert.equal(validIp.toString(), "http://93.184.216.34/page");

  const validIpv6 = await validateWebFetchTarget(
    "https://[2606:2800:220:1:248:1893:25c8:1946]/",
    async () => {
      throw new Error("DNS lookup should not run for IPv6 literals");
    },
  );
  assert.equal(validIpv6.hostname, "[2606:2800:220:1:248:1893:25c8:1946]");

  // Non-http/https schemes
  for (const badScheme of [
    "file:///etc/passwd",
    "ftp://example.com/file",
    "data:text/plain,hello",
    "javascript:alert(1)",
    "gopher://127.0.0.1:70/",
  ]) {
    await assert.rejects(
      () => validateWebFetchTarget(badScheme, publicLookup),
      /only supports http\/https/u,
    );
  }

  // Embedded credentials
  for (const credUrl of [
    "https://user:pass@example.com/",
    "https://user@example.com/",
    "https://:pass@example.com/",
  ]) {
    await assert.rejects(
      () => validateWebFetchTarget(credUrl, publicLookup),
      /embedded credentials/u,
    );
  }

  // Blocked local/internal hostnames
  for (const blockedHostUrl of [
    "http://localhost/admin",
    "http://LOCALHOST./admin",
    "http://api.localhost/v1",
    "http://printer.local/",
    "http://metadata.google.internal/computeMetadata/v1/",
    "http://router.home.arpa/",
    "http://metadata.goog/",
    "http://instance-data/latest/meta-data/",
  ]) {
    await assert.rejects(
      () => validateWebFetchTarget(blockedHostUrl, publicLookup),
      /blocked local or internal hostname/u,
    );
  }

  // Obfuscated IPv4 & IPv6 literals
  for (const privateLiteralUrl of [
    "http://127.0.0.1/",
    "http://127.0.0.1./",
    "http://127.1/",
    "http://2130706433/",
    "http://0x7f000001/",
    "http://0177.0.0.1/",
    "http://0.0.0.0/",
    "http://169.254.169.254/latest/meta-data/",
    "http://[::1]/",
    "http://[::]/",
    "http://[::ffff:127.0.0.1]/",
    "http://[::ffff:169.254.169.254]/",
    "http://[64:ff9b::127.0.0.1]/",
    "http://[2002:7f00:0001::]/",
  ]) {
    await assert.rejects(
      () => validateWebFetchTarget(privateLiteralUrl, publicLookup),
      /non-public IP address/u,
    );
  }

  // Empty DNS result
  await assert.rejects(
    () => validateWebFetchTarget("https://empty.example/", async () => []),
    /returned no addresses/u,
  );

  // Mixed public + private DNS result
  await assert.rejects(
    () =>
      validateWebFetchTarget("https://dual.example/", async () => [
        { address: "93.184.216.34", family: 4 },
        { address: "127.0.0.1", family: 4 },
      ]),
    /resolving to non-public IP address/u,
  );
});

test("fetchValidatedWebResponse validates every redirect hop and enforces WEB_FETCH_MAX_REDIRECTS", async () => {
  // Follow up to WEB_FETCH_MAX_REDIRECTS valid hops (including relative Location)
  const visited: string[] = [];
  const validChainFetch: typeof fetch = (async (input, init) => {
    assert.equal(init?.redirect, "manual");
    const current = String(input);
    visited.push(current);
    if (visited.length <= WEB_FETCH_MAX_REDIRECTS) {
      return new Response(null, {
        status: 302,
        headers: { location: `/hop-${visited.length}` },
      });
    }
    return new Response("ok", { status: 200, headers: { "content-type": "text/plain" } });
  }) as typeof fetch;

  const okResult = await fetchValidatedWebResponse("https://example.com/start", {
    lookup: publicLookup,
    fetchImpl: validChainFetch,
  });
  assert.equal(okResult.initialUrl, "https://example.com/start");
  assert.equal(okResult.finalUrl, `https://example.com/hop-${WEB_FETCH_MAX_REDIRECTS}`);
  assert.equal(okResult.response.status, 200);
  assert.equal(visited.length, WEB_FETCH_MAX_REDIRECTS + 1);

  // Exceeding WEB_FETCH_MAX_REDIRECTS fails
  const infiniteRedirectFetch: typeof fetch = (async () =>
    new Response(null, {
      status: 302,
      headers: { location: "/again" },
    })) as typeof fetch;

  await assert.rejects(
    () =>
      fetchValidatedWebResponse("https://example.com/loop", {
        lookup: publicLookup,
        fetchImpl: infiniteRedirectFetch,
      }),
    /exceeded maximum redirect limit/u,
  );

  // Redirect without Location header fails
  const missingLocationFetch: typeof fetch = (async () =>
    new Response(null, { status: 302 })) as typeof fetch;

  await assert.rejects(
    () =>
      fetchValidatedWebResponse("https://example.com/missing-loc", {
        lookup: publicLookup,
        fetchImpl: missingLocationFetch,
      }),
    /without a Location header/u,
  );

  // Redirect to internal target fails before calling fetch a second time
  let callCount = 0;
  const ssrfRedirectFetch: typeof fetch = (async () => {
    callCount += 1;
    return new Response(null, {
      status: 307,
      headers: { location: "http://169.254.169.254/latest/meta-data/" },
    });
  }) as typeof fetch;

  await assert.rejects(
    () =>
      fetchValidatedWebResponse("https://example.com/redirect-ssrf", {
        lookup: publicLookup,
        fetchImpl: ssrfRedirectFetch,
      }),
    /non-public IP address/u,
  );
  assert.equal(callCount, 1);
});

test("readResponseBodyWithLimit enforces Content-Length fast-path, streaming cap, and null-body fallback", async () => {
  // Exact boundary succeeds
  const exactResponse = new Response(new Uint8Array([1, 2, 3, 4]), {
    headers: { "content-length": "4" },
  });
  const exactBytes = await readResponseBodyWithLimit(exactResponse, 4);
  assert.deepEqual(Array.from(exactBytes), [1, 2, 3, 4]);

  // Content-Length fast-path rejects without reading stream and aborts controller
  let pulled = false;
  let canceled = false;
  const fastPathStream = new ReadableStream<Uint8Array>({
    pull() {
      pulled = true;
    },
    cancel() {
      canceled = true;
    },
  });
  const fastPathController = new AbortController();
  const oversizedHeaderResponse = new Response(fastPathStream, {
    headers: { "content-length": "1024" },
  });
  await assert.rejects(
    () => readResponseBodyWithLimit(oversizedHeaderResponse, 128, fastPathController),
    /exceeds maximum limit/u,
  );
  assert.equal(pulled, false);
  assert.equal(canceled, true);
  assert.equal(fastPathController.signal.aborted, true);

  // Streaming cap aborts mid-stream when Content-Length is absent or spoofed
  let chunksProduced = 0;
  let streamCanceled = false;
  const chunkedStream = new ReadableStream<Uint8Array>({
    pull(controller) {
      chunksProduced += 1;
      controller.enqueue(new Uint8Array(64).fill(0x41));
    },
    cancel() {
      streamCanceled = true;
    },
  });
  const streamController = new AbortController();
  const spoofedResponse = new Response(chunkedStream, {
    headers: { "content-length": "10" },
  });
  await assert.rejects(
    () => readResponseBodyWithLimit(spoofedResponse, 128, streamController),
    /exceeds maximum limit/u,
  );
  assert.equal(chunksProduced, 3);
  assert.equal(streamCanceled, true);
  assert.equal(streamController.signal.aborted, true);

  // Fallback when response.body is null
  const mockNullBodyOk = {
    headers: new Headers(),
    body: null,
    arrayBuffer: async () => new Uint8Array([9, 8, 7]).buffer,
  } as unknown as Response;
  assert.deepEqual(Array.from(await readResponseBodyWithLimit(mockNullBodyOk, 3)), [9, 8, 7]);

  const mockNullBodyTooBig = {
    headers: new Headers(),
    body: null,
    arrayBuffer: async () => new Uint8Array([9, 8, 7, 6]).buffer,
  } as unknown as Response;
  await assert.rejects(
    () => readResponseBodyWithLimit(mockNullBodyTooBig, 3),
    /exceeds maximum limit/u,
  );
});

test("validateWebFetchTarget and fetchValidatedWebResponse honor AbortSignal during DNS lookup", async () => {
  // Already-aborted signal fails before invoking lookup
  const preAbortedController = new AbortController();
  const preAbortReason = new Error("pre-aborted");
  preAbortedController.abort(preAbortReason);

  let preAbortedLookupCalled = false;
  await assert.rejects(
    () =>
      validateWebFetchTarget(
        "https://example.com/",
        async () => {
          preAbortedLookupCalled = true;
          return [{ address: "93.184.216.34", family: 4 }];
        },
        preAbortedController.signal,
      ),
    (error) => error === preAbortReason,
  );
  assert.equal(preAbortedLookupCalled, false);

  // Pending lookup races against abort and suppresses unhandled rejection if dangling DNS fails later
  const pendingController = new AbortController();
  const pendingAbortReason = new Error("dns-timed-out");
  let rejectDanglingDns: ((error: Error) => void) | undefined;

  const unhandledRejections: unknown[] = [];
  const onUnhandledRejection = (reason: unknown) => {
    unhandledRejections.push(reason);
  };
  process.on("unhandledRejection", onUnhandledRejection);

  try {
    const validationPromise = validateWebFetchTarget(
      "https://slow.example/",
      () =>
        new Promise((_resolve, reject) => {
          rejectDanglingDns = reject;
        }),
      pendingController.signal,
    );

    pendingController.abort(pendingAbortReason);
    await assert.rejects(
      () => validationPromise,
      (error) => error === pendingAbortReason,
    );

    rejectDanglingDns?.(new Error("late ENOTFOUND"));
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(unhandledRejections, []);
  } finally {
    process.off("unhandledRejection", onUnhandledRejection);
  }

  // fetchValidatedWebResponse forwards signal to redirect-hop DNS lookup
  const redirectController = new AbortController();
  const redirectAbortReason = new Error("redirect-dns-aborted");
  let lookupHop = 0;

  const redirectFetch: typeof fetch = (async () =>
    new Response(null, {
      status: 302,
      headers: { location: "https://tarpit.example/next" },
    })) as typeof fetch;

  const responsePromise = fetchValidatedWebResponse("https://start.example/", {
    signal: redirectController.signal,
    fetchImpl: redirectFetch,
    lookup: async () => {
      lookupHop += 1;
      if (lookupHop === 1) {
        return [{ address: "93.184.216.34", family: 4 }];
      }
      queueMicrotask(() => redirectController.abort(redirectAbortReason));
      return await new Promise(() => {});
    },
  });

  await assert.rejects(
    () => responsePromise,
    (error) => error === redirectAbortReason,
  );
  assert.equal(lookupHop, 2);
});

test("validateWebFetchTarget rejects empty hostname labels and preserves exact rawHost for DNS lookup", async () => {
  for (const malformedHostUrl of [
    "http://.example.com/",
    "http://a..b.example/",
    "http://example.com../",
    "http://./",
    "http://localhost../",
  ]) {
    let lookupCalled = false;
    await assert.rejects(
      () =>
        validateWebFetchTarget(malformedHostUrl, async () => {
          lookupCalled = true;
          return [{ address: "93.184.216.34", family: 4 }];
        }),
      /Invalid URL hostname/u,
      `expected empty-label hostname to be rejected: ${malformedHostUrl}`,
    );
    assert.equal(lookupCalled, false);
  }

  // Single trailing dot is stripped for blocked-hostname checks
  let blockedLookupCalled = false;
  await assert.rejects(
    () =>
      validateWebFetchTarget("http://sub.localhost./", async () => {
        blockedLookupCalled = true;
        return [{ address: "93.184.216.34", family: 4 }];
      }),
    /blocked local or internal hostname/u,
  );
  assert.equal(blockedLookupCalled, false);

  // Valid trailing-dot hostnames pass exact unbracketed rawHost to lookup
  const lookedUpHosts: string[] = [];
  const recordingLookup: WebFetchDnsLookup = async (hostname) => {
    lookedUpHosts.push(hostname);
    return [{ address: "93.184.216.34", family: 4 }];
  };

  const fqdnUrl = await validateWebFetchTarget("https://Example.COM./docs", recordingLookup);
  assert.equal(fqdnUrl.hostname, "example.com.");

  const singleLabelFqdnUrl = await validateWebFetchTarget("http://svc./", recordingLookup);
  assert.equal(singleLabelFqdnUrl.hostname, "svc.");

  assert.deepEqual(lookedUpHosts, ["example.com.", "svc."]);
});

test("fetchValidatedWebResponse validates maxRedirects and strips credential headers across cross-origin redirects", async () => {
  // Invalid maxRedirects values are rejected before DNS or fetch runs
  for (const invalidMaxRedirects of [
    Number.NaN,
    -1,
    1.5,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
  ]) {
    let lookupCalled = false;
    let fetchCalled = false;
    await assert.rejects(
      () =>
        fetchValidatedWebResponse("https://example.com/", {
          maxRedirects: invalidMaxRedirects,
          lookup: async () => {
            lookupCalled = true;
            return [{ address: "93.184.216.34", family: 4 }];
          },
          fetchImpl: (async () => {
            fetchCalled = true;
            return new Response("ok", { status: 200 });
          }) as typeof fetch,
        }),
      /Invalid maxRedirects limit/u,
    );
    assert.equal(lookupCalled, false);
    assert.equal(fetchCalled, false);
  }

  // maxRedirects: 0 permits non-redirect responses and rejects the first redirect
  const okZeroRedirects = await fetchValidatedWebResponse("https://example.com/direct", {
    maxRedirects: 0,
    lookup: publicLookup,
    fetchImpl: (async () => new Response("ok", { status: 200 })) as typeof fetch,
  });
  assert.equal(okZeroRedirects.response.status, 200);

  await assert.rejects(
    () =>
      fetchValidatedWebResponse("https://example.com/redir", {
        maxRedirects: 0,
        lookup: publicLookup,
        fetchImpl: (async () =>
          new Response(null, { status: 302, headers: { location: "/next" } })) as typeof fetch,
      }),
    /exceeded maximum redirect limit \(0\)/u,
  );

  // Same-origin redirect keeps credentials; cross-origin strips them for that and all subsequent hops
  const seenRequests: Array<{ url: string; headers: Headers }> = [];
  const callerHeaders = new Headers({
    Authorization: "Bearer top-secret",
    "Proxy-Authorization": "Basic cHJveHk=",
    Cookie: "session=abc",
    "X-Custom": "keep-me",
  });

  const redirectChainFetch: typeof fetch = (async (input, init) => {
    const url = String(input);
    seenRequests.push({ url, headers: new Headers(init?.headers) });
    if (url === "https://a.example/start") {
      return new Response(null, { status: 302, headers: { location: "/same-origin" } });
    }
    if (url === "https://a.example/same-origin") {
      return new Response(null, {
        status: 302,
        headers: { location: "https://b.example/cross-origin" },
      });
    }
    if (url === "https://b.example/cross-origin") {
      return new Response(null, {
        status: 302,
        headers: { location: "https://a.example/back-to-origin" },
      });
    }
    return new Response("done", { status: 200 });
  }) as typeof fetch;

  const result = await fetchValidatedWebResponse("https://a.example/start", {
    lookup: publicLookup,
    headers: callerHeaders,
    fetchImpl: redirectChainFetch,
  });

  assert.equal(result.finalUrl, "https://a.example/back-to-origin");
  assert.equal(seenRequests.length, 4);

  // Hop 0 (initial) and Hop 1 (same-origin) retain credentials
  for (const hopIndex of [0, 1]) {
    const hop = seenRequests[hopIndex]!;
    assert.equal(hop.headers.get("authorization"), "Bearer top-secret");
    assert.equal(hop.headers.get("proxy-authorization"), "Basic cHJveHk=");
    assert.equal(hop.headers.get("cookie"), "session=abc");
    assert.equal(hop.headers.get("x-custom"), "keep-me");
  }

  // Hop 2 (cross-origin) and Hop 3 (redirected back to original origin) have credentials stripped
  for (const hopIndex of [2, 3]) {
    const hop = seenRequests[hopIndex]!;
    assert.equal(hop.headers.get("authorization"), null);
    assert.equal(hop.headers.get("proxy-authorization"), null);
    assert.equal(hop.headers.get("cookie"), null);
    assert.equal(hop.headers.get("x-custom"), "keep-me");
  }

  // Caller-owned Headers object is never mutated
  assert.equal(callerHeaders.get("authorization"), "Bearer top-secret");
  assert.equal(callerHeaders.get("proxy-authorization"), "Basic cHJveHk=");
  assert.equal(callerHeaders.get("cookie"), "session=abc");
});

test("fetchWithPinnedAddresses connects strictly to pinned IP without DNS, preserving Host and supporting gzip/204/cancel", async () => {
  let seenHostHeader: string | undefined;
  let seenCustomHeader: string | undefined;
  let streamClosedEarly = false;

  const server = createServer((req, res) => {
    seenHostHeader = req.headers.host;
    seenCustomHeader =
      typeof req.headers["x-test"] === "string" ? req.headers["x-test"] : undefined;

    if (req.url === "/gzip") {
      const payload = gzipSync(Buffer.from("hello compressed world", "utf8"));
      res.writeHead(200, {
        "content-type": "text/plain; charset=utf-8",
        "content-encoding": "gzip",
        "content-length": String(payload.byteLength),
      });
      res.end(payload);
      return;
    }
    if (req.url === "/empty") {
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.url === "/stream-bomb") {
      res.writeHead(200, { "content-type": "text/plain" });
      const chunk = Buffer.alloc(16 * 1024, 0x42);
      const timer = setInterval(() => {
        if (!res.destroyed) {
          res.write(chunk);
        }
      }, 5);
      const stop = () => {
        streamClosedEarly = true;
        clearInterval(timer);
      };
      req.once("close", stop);
      res.once("close", stop);
      return;
    }
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("pinned-ok");
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const { port } = server.address() as AddressInfo;

  try {
    // Non-existent domain ".invalid" succeeds ONLY because pinnedLookup bypasses DNS completely!
    const plainRes = await fetchWithPinnedAddresses(
      new URL(`http://rebinding-proof.invalid:${port}/ok`),
      [{ address: "127.0.0.1", family: 4 }],
      { headers: { "X-Test": "pinned" } },
    );
    assert.equal(plainRes.status, 200);
    assert.equal(seenHostHeader, `rebinding-proof.invalid:${port}`);
    assert.equal(seenCustomHeader, "pinned");
    assert.equal(
      new TextDecoder().decode(await readResponseBodyWithLimit(plainRes, 1024)),
      "pinned-ok",
    );

    // Gzip response decompresses cleanly and strips content-encoding/content-length
    const gzipRes = await fetchWithPinnedAddresses(
      new URL(`http://rebinding-proof.invalid:${port}/gzip`),
      [{ address: "127.0.0.1", family: 4 }],
    );
    assert.equal(gzipRes.headers.get("content-encoding"), null);
    assert.equal(
      new TextDecoder().decode(await readResponseBodyWithLimit(gzipRes, 1024)),
      "hello compressed world",
    );

    // 204 null-body status resolves cleanly
    const emptyRes = await fetchWithPinnedAddresses(
      new URL(`http://rebinding-proof.invalid:${port}/empty`),
      [{ address: "127.0.0.1", family: 4 }],
    );
    assert.equal(emptyRes.status, 204);
    assert.equal(emptyRes.body, null);

    // Streaming limit abort tears down the underlying TCP socket promptly
    const bombController = new AbortController();
    const bombRes = await fetchWithPinnedAddresses(
      new URL(`http://rebinding-proof.invalid:${port}/stream-bomb`),
      [{ address: "127.0.0.1", family: 4 }],
      { signal: bombController.signal },
    );
    await assert.rejects(
      () => readResponseBodyWithLimit(bombRes, 4 * 1024, bombController),
      /exceeds maximum limit/u,
    );
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(streamClosedEarly, true);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
