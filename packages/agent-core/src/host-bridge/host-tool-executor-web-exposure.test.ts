import assert from "node:assert/strict";
import { test } from "vitest";

import { toolNamesFromDefinitions } from "../unknown-tool-error.js";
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

async function codeModeToolNamesFor(options?: { webFetchEnabled?: boolean }): Promise<string[]> {
  const executor = createExecutor();
  await executor.refreshCaches();
  if (options?.webFetchEnabled !== undefined) {
    executor.setWebFetchEnabled(options.webFetchEnabled);
  }
  assert.deepEqual(toolNamesFromDefinitions(executor.toolDefinitionsJson()), ["execute"]);
  return executor.codeModeToolDescriptors().map((descriptor) => descriptor.canonicalName);
}

test("default exposure keeps web_fetch inside Code Mode", async () => {
  const names = await codeModeToolNamesFor();
  assert.ok(names.includes("web_fetch"));
});

test("webFetchEnabled=false hides web_fetch from Code Mode", async () => {
  const names = await codeModeToolNamesFor({ webFetchEnabled: false });
  assert.ok(!names.includes("web_fetch"));
});
