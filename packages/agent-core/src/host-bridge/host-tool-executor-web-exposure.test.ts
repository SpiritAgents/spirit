import assert from "node:assert/strict";
import { test } from "vitest";

import { JsonRpcPeer } from "./framing.js";
import { HostToolExecutorProxy, type LocalHostToolService } from "./host-tool-executor.js";

const TOOL_DEFINITION_ENVIRONMENT = {
  shellDisplayName: "shell",
  commandParameterDescription: "Command to run.",
};

function createExecutor(): HostToolExecutorProxy {
  const peer = {
    call: async () => ({}),
    notify: () => {},
  } as unknown as JsonRpcPeer;
  const executor = new HostToolExecutorProxy(peer);
  executor.setLocalHostService({
    toolDefinitionEnvironment: () => TOOL_DEFINITION_ENVIRONMENT,
  } as unknown as LocalHostToolService);
  return executor;
}

test("disabling web fetch removes it from Code Mode", async () => {
  const executor = createExecutor();
  await executor.refreshCaches();
  const hasWebFetch = () =>
    executor.codeModeToolDescriptors().some((d) => d.canonicalName === "web_fetch");
  assert.equal(hasWebFetch(), true);
  executor.setWebFetchEnabled(false);
  assert.equal(hasWebFetch(), false);
});
