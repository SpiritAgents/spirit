import assert from "node:assert/strict";
import { test } from "vitest";

import type { LlmTransportConfig } from "../provider-config.js";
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

async function codeModeToolNamesFor(config?: LlmTransportConfig): Promise<string[]> {
  const executor = createExecutor();
  await executor.refreshCaches();
  if (config) {
    executor.setTransportConfigForToolDefinitions(config);
  }
  assert.deepEqual(toolNamesFromDefinitions(executor.toolDefinitionsJson()), ["execute"]);
  return executor.codeModeToolDescriptors().map((descriptor) => descriptor.canonicalName);
}

const DECLARED_PROVIDER_TOOLS_CONFIG: LlmTransportConfig = {
  apiKey: "k",
  model: "step-3",
  providerTools: [
    {
      label: "Web Search",
      tools: [
        {
          type: "function",
          function: {
            name: "web_search",
            parameters: { type: "object", properties: {} },
          },
        },
      ],
      execute: { path: "/search" },
    },
  ],
};

test("default exposure keeps web_fetch inside Code Mode", async () => {
  const names = await codeModeToolNamesFor(DECLARED_PROVIDER_TOOLS_CONFIG);
  assert.ok(names.includes("web_fetch"));
});

test("webFetchEnabled=false hides web_fetch from Code Mode", async () => {
  const names = await codeModeToolNamesFor({
    ...DECLARED_PROVIDER_TOOLS_CONFIG,
    webFetchEnabled: false,
  });
  assert.ok(!names.includes("web_fetch"));
});

test("host-executed provider tools merge into Code Mode descriptors when enabled", async () => {
  const names = await codeModeToolNamesFor(DECLARED_PROVIDER_TOOLS_CONFIG);
  assert.ok(names.includes("web_search"));

  const disabledNames = await codeModeToolNamesFor({
    ...DECLARED_PROVIDER_TOOLS_CONFIG,
    providerToolsEnabled: false,
  });
  assert.ok(!disabledNames.includes("web_search"));
});

test("Plan mode exposes create_plan with edit_file by default and apply_patch when options.applyPatch is set", async () => {
  const executor = createExecutor();
  await executor.refreshCaches();
  executor.setAgentModeToolExposure("plan");
  const planDescriptor = executor
    .codeModeToolDescriptors()
    .find((descriptor) => descriptor.canonicalName === "create_plan");
  assert.ok(planDescriptor);
  assert.ok(executor.codeModeToolDescriptors().some((d) => d.canonicalName === "edit_file"));
  executor.setTransportConfigForToolDefinitions({
    transportKind: "open-responses",
    apiKey: "fixture",
    model: "fixture-model",
    options: { applyPatch: true },
  });
  assert.deepEqual(toolNamesFromDefinitions(executor.toolDefinitionsJson()), ["execute"]);
  assert.ok(executor.codeModeToolDescriptors().some((d) => d.canonicalName === "apply_patch"));
  assert.ok(!executor.codeModeToolDescriptors().some((d) => d.canonicalName === "edit_file"));
  const applyPatchPlanDescriptor = executor
    .codeModeToolDescriptors()
    .find((descriptor) => descriptor.canonicalName === "create_plan");
  assert.match(JSON.stringify(applyPatchPlanDescriptor?.inputSchema), /apply_patch/);
});
