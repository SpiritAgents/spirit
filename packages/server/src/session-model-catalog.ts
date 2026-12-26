import { modelRefKey } from "@spiritagent/config";
import type { StoredSessionModel } from "@spiritagent/sessions/store/session-store";
import type { SessionModelOptions } from "./protocol/methods.js";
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

/** Only the selected model needs knob metadata. Keep extension tool schemas out of client menus. */
export function sessionModelOptions(
  catalog: SpiritCatalogModel[],
  selected: StoredSessionModel | undefined,
): SessionModelOptions {
  const currentModel = selected && modelRefKey(selected);
  const models = catalog
    .filter(
      ({ profile, operations }) =>
        !profile || profile.capabilities.includes("languageModel") || operations?.length,
    )
    .map(({ id, ref, providerDisplayName, profile }) => ({
      id,
      name: profile?.displayName?.trim() || ref.name,
      provider: providerDisplayName,
    }));
  const current = catalog.find((model) => model.id === currentModel);
  const result: SessionModelOptions = { models, ...(currentModel ? { currentModel } : {}) };
  if (!current?.profile?.capabilities.includes("languageModel")) return result;
  const knobs = { ...current.preferences, ...selected?.options };
  if (current.profile.effort?.values.length) {
    result.effort = {
      values: current.profile.effort.values,
      ...(knobs.effort ? { current: knobs.effort } : {}),
    };
  }
  if (current.profile.modes?.length) {
    result.mode = { values: current.profile.modes, ...(knobs.mode ? { current: knobs.mode } : {}) };
  }
  return result;
}
