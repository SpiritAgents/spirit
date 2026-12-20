import assert from "node:assert/strict";
import { test } from "vitest";

import { McpService } from "../mcp/service.js";
import type { LspHostServiceInstance } from "./lsp-host-bindings.js";
import { JsonRpcPeer } from "./framing.js";
import { HostToolExecutorProxy, type LocalHostToolService } from "./host-tool-executor.js";

const TOOL_DEFINITION_ENVIRONMENT = {
  shellDisplayName: "shell",
  commandParameterDescription: "Command to run.",
};

function createTrackedMcpService() {
  let revision = 1;
  let toolDefsCalls = 0;
  let toolIndexCalls = 0;
  const fake = Object.create(McpService.prototype) as McpService;
  fake.catalogRevision = () => revision;
  fake.ensureToolingCacheInBackground = () => {};
  fake.toolDefinitionsJson = () => {
    toolDefsCalls += 1;
    return [];
  };
  fake.toolIndexEntries = () => {
    toolIndexCalls += 1;
    return [
      {
        server: "demo",
        displayName: "Demo",
        toolName: `tool_rev_${revision}`,
        description: "Mock tool",
        inputSchema: { type: "object", properties: {} },
      },
    ];
  };
  fake.catalogSnapshot = () => ({ servers: [], totalToolCount: 0, totalResourceCount: 0 });
  fake.startBackgroundRefreshInBackground = () => {};

  return {
    mcp: fake,
    bumpRevision: () => {
      revision += 1;
    },
    counts: () => ({ toolDefsCalls, toolIndexCalls }),
  };
}

function createExecutor(mcp: McpService): HostToolExecutorProxy {
  const peer = {
    call: async () => ({}),
    notify: () => {},
  } as unknown as JsonRpcPeer;
  return new HostToolExecutorProxy(peer, mcp);
}

test("defers merged tool definition rebuilds across setters and skips unchanged refreshCaches", async () => {
  const { mcp, bumpRevision, counts } = createTrackedMcpService();
  const executor = createExecutor(mcp);
  let models = ["provider-a::model-1"];

  executor.setLocalHostService({
    toolDefinitionEnvironment: () => TOOL_DEFINITION_ENVIRONMENT,
  } as unknown as LocalHostToolService);
  executor.setModelProfile({ applyPatch: false } as never);
  executor.setActiveProvider({ providerId: "provider-a", extensionId: "ext/a" } as never);
  executor.setWebFetchEnabled(true);
  executor.setBuiltInLazyTools([]);
  executor.setTodoToolDefinitions([]);
  executor.setDreamToolDefinitions([]);
  executor.setLanguageModelSelectorResolver(() => models);
  await executor.refreshCaches();

  // Zero rebuilds until a caller actually reads definitions or descriptors.
  assert.deepEqual(counts(), { toolDefsCalls: 0, toolIndexCalls: 0 });

  const defs1 = executor.toolDefinitionsJson();
  assert.equal(defs1.length, 1);
  assert.deepEqual(counts(), { toolDefsCalls: 1, toolIndexCalls: 1 });

  // Repeated refreshCaches and reads with unchanged inputs/revision perform zero rebuilds.
  for (let i = 0; i < 20; i += 1) {
    await executor.refreshCaches();
    assert.equal(executor.toolDefinitionsJson(), defs1);
    executor.codeModeToolDescriptors();
    executor.mcpToolCatalogSnapshot();
  }
  assert.deepEqual(counts(), { toolDefsCalls: 1, toolIndexCalls: 1 });

  // Changing MCP catalog revision triggers exactly one rebuild on next read.
  bumpRevision();
  assert.deepEqual(counts(), { toolDefsCalls: 1, toolIndexCalls: 1 });
  const descriptorsAfterBump = executor.codeModeToolDescriptors();
  assert.equal(
    descriptorsAfterBump.some((d) => d.toolName === "tool_rev_2"),
    true,
  );
  assert.deepEqual(counts(), { toolDefsCalls: 2, toolIndexCalls: 2 });

  // Changing language model selectors lazily triggers a rebuild on read.
  models = ["provider-a::model-1", "provider-b::model-2"];
  executor.toolDefinitionsJson();
  assert.deepEqual(counts(), { toolDefsCalls: 3, toolIndexCalls: 3 });

  // Mutating a setter marks dirty without eagerly rebuilding until read.
  executor.setWebFetchEnabled(false);
  assert.deepEqual(counts(), { toolDefsCalls: 3, toolIndexCalls: 3 });
  assert.equal(
    executor.codeModeToolDescriptors().some((d) => d.canonicalName === "web_fetch"),
    false,
  );
  assert.deepEqual(counts(), { toolDefsCalls: 4, toolIndexCalls: 4 });
});

test("rebuilds lazily when LSP ready providers change dynamically", async () => {
  const { mcp, counts } = createTrackedMcpService();
  const executor = createExecutor(mcp);
  executor.setLocalHostService({
    toolDefinitionEnvironment: () => TOOL_DEFINITION_ENVIRONMENT,
  } as unknown as LocalHostToolService);

  let readyProviders: Array<{
    displayName: string;
    languageLabels: string[];
    extensions: string[];
  }> = [];

  class FakeLspService implements LspHostServiceInstance {
    readonly enabled = true;
    constructor(readonly workspaceRoot: string) {}
    async probe(): Promise<boolean> {
      return true;
    }
    async dispose(): Promise<void> {}
    async syncFromRecordedChange(): Promise<void> {}
    hasReadyProviderForPath(): boolean {
      return readyProviders.length > 0;
    }
    async getDiagnosticsForPath() {
      return { relativePath: "", diagnostics: [], formatted: "" };
    }
    readyProvidersForToolDefinitions() {
      return readyProviders;
    }
  }

  executor.setLspHostBindings({
    LspService: FakeLspService,
    appendLspDiagnosticsAfterWriteIfNeeded: async (_lsp, _req, output) => output,
  });

  await executor.setLspWorkspaceRoot("/tmp/ws");
  await executor.refreshCaches();
  assert.deepEqual(counts(), { toolDefsCalls: 0, toolIndexCalls: 0 });

  executor.toolDefinitionsJson();
  assert.deepEqual(counts(), { toolDefsCalls: 1, toolIndexCalls: 1 });

  // No change -> no rebuild.
  executor.toolDefinitionsJson();
  assert.deepEqual(counts(), { toolDefsCalls: 1, toolIndexCalls: 1 });

  // LSP provider becomes ready -> triggers rebuild on read.
  readyProviders = [{ displayName: "TypeScript", languageLabels: ["TS"], extensions: [".ts"] }];
  const descriptors = executor.codeModeToolDescriptors();
  assert.equal(
    descriptors.some((d) => d.canonicalName === "get_diagnostics"),
    true,
  );
  assert.deepEqual(counts(), { toolDefsCalls: 2, toolIndexCalls: 2 });
});
