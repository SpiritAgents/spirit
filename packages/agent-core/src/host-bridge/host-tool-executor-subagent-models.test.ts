import assert from "node:assert/strict";
import { test } from "vitest";

import { isJsonObject } from "../tool-agent.js";
import { JsonRpcPeer } from "./framing.js";
import { HostToolExecutorProxy, type LocalHostToolService } from "./host-tool-executor.js";

function createExecutor(): HostToolExecutorProxy {
  const peer = {
    call: async () => ({}),
    notify: () => {},
  } as unknown as JsonRpcPeer;
  const executor = new HostToolExecutorProxy(peer);
  executor.setLocalHostService({
    toolDefinitionEnvironment: () => ({
      shellDisplayName: "shell",
      commandParameterDescription: "Command to run.",
    }),
  } as unknown as LocalHostToolService);
  return executor;
}

function subagentModelSchema(executor: HostToolExecutorProxy) {
  const descriptor = executor
    .codeModeToolDescriptors()
    .find((entry) => entry.canonicalName === "subagent");
  assert.ok(descriptor);
  const parameters = descriptor.inputSchema;
  assert.ok(isJsonObject(parameters as never));
  const properties = parameters.properties as Record<string, unknown>;
  assert.ok(isJsonObject(properties as never));
  const model = properties.model as Record<string, unknown>;
  assert.ok(isJsonObject(model as never));
  return { model, required: parameters.required };
}

test("subagent model is optional and its available selectors refresh live inside Code Mode", async () => {
  let selectors = ["legacy::shared"];
  const executor = createExecutor();
  executor.setSubagentLanguageModelSelectorResolver(() => selectors);
  await executor.refreshCaches();

  const initial = subagentModelSchema(executor);
  assert.deepEqual(initial.required, ["prompt"]);
  assert.match(String(initial.model.description), /providerId::modelId/);
  assert.match(String(initial.model.description), /inherit the current main agent model/);
  assert.match(String(initial.model.description), /keep the target session's current model/);
  assert.match(String(initial.model.description), /Available language models: legacy::shared\./);

  selectors = ["beta::vendor/reasoning", "alpha::shared"];
  const refreshed = subagentModelSchema(executor);
  assert.match(
    String(refreshed.model.description),
    /Available language models: alpha::shared, beta::vendor\/reasoning\./,
  );
  assert.doesNotMatch(String(refreshed.model.description), /legacy::shared/);

  selectors = [];
  const emptied = subagentModelSchema(executor);
  assert.doesNotMatch(String(emptied.model.description), /Available language models:/);
});
