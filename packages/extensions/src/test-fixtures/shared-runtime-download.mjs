import assert from "node:assert/strict";
import dns from "node:dns";
import { once } from "node:events";
import { createServer } from "node:http";
import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";

const root = pathToFileURL(process.cwd() + "/");
registerHooks({
  resolve(id, context, next) {
    const result = next(id, context);
    assert.ok(result.url.startsWith("node:") || result.url.startsWith(root.href), id);
    return result;
  },
});

let requests = 0;
const server = createServer((_req, res) => {
  requests++;
  res.end("unexpected");
});
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  // A public-looking URL resolving to loopback must hit the SDK's pinned
  // lookup and be rejected before the transport can contact the service.
  const lookups = [];
  dns.lookup = (hostname, _options, callback) => {
    lookups.push(hostname);
    process.nextTick(callback, null, [{ address: "127.0.0.1", family: 4 }]);
  };
  const { createDownload } = await import(new URL("ai.mjs", root));
  const url = new URL(`http://cdn.invalid:${server.address().port}/asset`);
  await assert.rejects(createDownload()({ url }));
  assert.deepEqual(lookups, ["cdn.invalid"]);
  assert.equal(requests, 0);
} finally {
  server.closeAllConnections();
  await server[Symbol.asyncDispose]();
}
