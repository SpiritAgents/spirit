import assert from "node:assert/strict";
import { test } from "vitest";

import { buildExecuteToolDescription } from "@spiritagent/code-mode";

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
  let selectors = ["initial::shared"];
  const executor = createExecutor();
  executor.setSubagentLanguageModelSelectorResolver(() => selectors);
  await executor.refreshCaches();

  const initial = subagentModelSchema(executor);
  assert.deepEqual(initial.required, ["prompt"]);
  assert.deepEqual(initial.model.enum, ["initial::shared"]);

  selectors = ["beta::vendor/reasoning", "alpha::shared"];
  const refreshed = subagentModelSchema(executor);
  assert.deepEqual(refreshed.model.enum, ["alpha::shared", "beta::vendor/reasoning"]);

  selectors = [];
  const emptied = subagentModelSchema(executor);
  assert.equal("enum" in emptied.model, false);
});

test("compiled Code Mode signature exposes the full set of subagent models", async () => {
  const selectors = Array.from(
    { length: 40 },
    (_, index) =>
      `provider-${String(index + 1).padStart(2, "0")}::long-model-name-variant-${index + 1}`,
  );
  const executor = createExecutor();
  executor.setSubagentLanguageModelSelectorResolver(() => selectors);
  await executor.refreshCaches();

  const description = buildExecuteToolDescription(executor.codeModeToolDescriptors());
  for (const selector of selectors) {
    assert.ok(description.includes(JSON.stringify(selector)), selector);
  }
});
