import { PassThrough } from "node:stream";

import { JsonRpcPeer } from "@spiritagent/agent-core/host-bridge";

/** The daemon executes tools locally. The peer needs streams for construction but must stay unstarted. */
export function createNoopPeer(): JsonRpcPeer {
  const dummyInput = new PassThrough();
  const dummyOutput = new PassThrough();
  dummyInput.end();
  dummyOutput.resume();
  const peer = new JsonRpcPeer(dummyInput, dummyOutput);
  return peer;
}
