import type { SpiritCatalogModel } from "@spiritagent/extension-sdk";
import { listModelCatalog } from "@spiritagent/provider-host";
import type { DaemonProviderRuntime } from "./provider-runtime.js";
import type { ServerRuntimeResult } from "./runtime-factory.js";

type SessionTools = Pick<ServerRuntimeResult, "toolExecutor" | "mcpService">;

export async function listSessionModels(
  runtime: DaemonProviderRuntime,
  session?: SessionTools,
): Promise<SpiritCatalogModel[]> {
  const catalog = await listModelCatalog(
    await runtime.readExtensionConfigOrEmpty(),
    runtime.registry,
  );
  // Code Mode normalizes and disambiguates names. An overlay may also have
  // replaced the server since the provider registered its operation.
  const paths = new Map(
    session?.toolExecutor
      .codeModeToolDescriptors()
      .map(({ canonicalName, jsPath }) => [canonicalName, jsPath]),
  );
  return catalog.map(({ operations, ...model }) => {
    if (!operations) return model;
    return {
      ...model,
      operations: operations.map(({ extensionId, tool, ...operation }) => {
        const owner = session?.mcpService.lookupExtensionServerOwnership(tool.server);
        const jsPath =
          owner?.extensionId === extensionId &&
          owner.modelTools?.[tool.name]?.artifact === operation.output
            ? paths.get(`mcp:${tool.server}/${tool.name}`)
            : undefined;
        return { ...operation, tool: jsPath ? { ...tool, jsPath } : tool };
      }),
    };
  });
}
