import path from "node:path";
import {
  createLlmImageContentPart,
  createLlmVideoContentPart,
  createToolExecutionTextOutput,
  type JsonValue,
  type LlmImageContentPart,
  type LlmVideoContentPart,
  type ToolExecutionOutput,
  type AgentRuntimeOptions,
  type ToolAgentState,
  type ProviderRuntimeConfig,
} from "@spiritagent/agent-core";
import { modelRefKey } from "@spiritagent/config";
import {
  generatedMediaMarkdown,
  isJsonObject,
  validateModelCapabilityOptions,
  type ProviderAssetRef,
  type ResolvedModelCapability,
} from "@spiritagent/provider";
import { computeInstanceConfigHash, resolveCatalogModel } from "@spiritagent/provider-host";
import type { StoredSessionModel } from "@spiritagent/sessions/store/session-store";
import {
  buildManagedGeneratedAssetRef,
  parseManagedGeneratedAssetReference,
  resolveWorkspaceFileReferencePath,
} from "@spiritagent/workspace";
import type { DaemonProviderRuntime } from "../provider-runtime.js";

type Artifact = LlmImageContentPart | LlmVideoContentPart;
interface ModelToolCall {
  extensionId: string;
  server: string;
  toolName: string;
  args: Record<string, unknown>;
  signal?: AbortSignal;
  resolvedPaths?: Record<string, string | string[]>;
  attachAssets?: (assets: Artifact[]) => void;
}

type CapabilityRuntime = Pick<DaemonProviderRuntime, "readExtensionConfigOrEmpty" | "assets"> & {
  registry: Pick<
    DaemonProviderRuntime["registry"],
    "inspectInstances" | "refreshCatalog" | "invokeModelCapability"
  >;
};

/** The daemon binds both direct turns and MCP calls to the current catalog and the original arguments. */
export async function invokeModelTool(
  runtime: CapabilityRuntime,
  call: ModelToolCall,
  binding?: { providerId: string; expectedInstanceHash: string | undefined },
) {
  const { model, prompt, ...options } = call.args;
  if (typeof model !== "string" || !model.trim() || typeof prompt !== "string" || !prompt.trim()) {
    throw new Error("An exact model ID and a non-empty prompt are required.");
  }
  call.signal?.throwIfAborted();
  let config = await runtime.readExtensionConfigOrEmpty();
  if (binding) {
    const instance = config.providers.find(({ id }) => id === binding.providerId);
    if (!instance || computeInstanceConfigHash(instance) !== binding.expectedInstanceHash) {
      throw new Error("The selected provider changed. Select the model again.");
    }
    config = { ...config, providers: [instance] };
  }
  const selected = await resolveCatalogModel(
    config,
    runtime.registry,
    model,
    undefined,
    call.signal,
  );
  const definition = selected.modelCapabilities?.find(
    (operation) =>
      operation.extensionId === call.extensionId &&
      operation.tool.server === call.server &&
      operation.tool.name === call.toolName &&
      selected.profile?.capabilities?.includes(operation.id),
  );
  if (!definition)
    throw new Error(
      `Model "${selected.id}" does not support this operation. Check tools.spirit.models.`,
    );

  let paths: { reference: string; approved: string }[] = [];
  if (definition.referenceImages) {
    const { argument, maxItems } = definition.referenceImages;
    const refs = options[argument];
    delete options[argument];
    if (refs !== undefined) {
      const approved = call.resolvedPaths?.[argument];
      if (
        !Array.isArray(refs) ||
        !refs.length ||
        refs.length > maxItems ||
        !refs.every((ref): ref is string => typeof ref === "string" && !!ref.trim()) ||
        !Array.isArray(approved) ||
        approved.length !== refs.length
      ) {
        throw new Error("Missing or invalid authorized reference images.");
      }
      paths = refs.map((reference, index) => ({ reference, approved: approved[index]! }));
    }
  }
  if (!isJsonObject(options)) throw new Error("Invalid operation options.");
  validateModelCapabilityOptions(definition, options);
  const releases: Array<() => void> = [];
  try {
    const references: ProviderAssetRef[] = [];
    for (const { reference, approved } of paths) {
      call.signal?.throwIfAborted();
      // Snapshot only the explicitly approved images. The provider never receives a local path.
      const image = await runtime.assets.readReferenceImage(reference, approved, call.signal);
      const handle = runtime.assets.allowRequestAsset(image);
      releases.push(handle.release);
      references.push({ id: handle.id, mimeType: image.mimeType, filename: image.filename });
    }
    call.signal?.throwIfAborted();
    const items = await runtime.registry.invokeModelCapability(config, {
      instanceId: selected.ref.providerId,
      model: selected.ref.name,
      prompt: prompt.trim(),
      options,
      references,
      capability: definition.id,
      ownerExtensionId: definition.extensionId,
      ...(call.signal ? { signal: call.signal } : {}),
    });
    if (!items.length) throw new Error("The provider returned no generated artifacts.");
    const parts: Artifact[] = [];
    const assets = await Promise.all(
      items.map(async ({ asset, revisedPrompt }) => {
        if (asset.mimeType && !asset.mimeType.startsWith(`${definition.output}/`)) {
          throw new Error("The generated file has an unexpected media type.");
        }
        const { file, mimeType } = await runtime.assets.resolveGeneratedAsset(
          asset.id,
          definition.output,
        );
        const ref = buildManagedGeneratedAssetRef(definition.output, path.basename(file));
        return {
          file,
          ref,
          mimeType,
          ...(revisedPrompt ? { revisedPrompt } : {}),
        };
      }),
    );
    call.signal?.throwIfAborted();
    for (const { file } of assets)
      parts.push(
        definition.output === "image"
          ? createLlmImageContentPart(file)
          : createLlmVideoContentPart(file),
      );
    call.attachAssets?.(parts);
    return { model: selected.id, assets: assets.map(({ file: _file, ...asset }) => asset) };
  } finally {
    for (const release of releases) release();
  }
}

type DirectTurn = NonNullable<
  AgentRuntimeOptions<ProviderRuntimeConfig, ToolAgentState, JsonValue>["directToolTurn"]
>;

/** A direct request contains just the submitted prompt and its explicit attachments. */
export function directModelTurn(
  runtime: CapabilityRuntime,
  model: StoredSessionModel,
  operation: ResolvedModelCapability,
  {
    workspaceRoot,
    expectedInstanceHash,
  }: { workspaceRoot: string; expectedInstanceHash: string | undefined },
): DirectTurn {
  return ({ input, images, files }) => {
    const referencePaths = [...new Set([...images, ...files.map((file) => file.path)])];
    const argument = operation.referenceImages?.argument;
    const args = {
      ...model.generationOptions,
      model: modelRefKey(model),
      prompt: input,
      ...(referencePaths.length && argument ? { [argument]: referencePaths } : {}),
    };
    const { server, name: toolName } = operation.tool;
    const argumentsJson = JSON.stringify({
      provider: "mcp",
      server,
      tool: toolName,
      arguments: args,
    });
    return {
      name: "tool_call",
      argumentsJson,
      request: {
        kind: "lazyToolGateway",
        directModelTurn: true,
        name: "tool_call",
        argumentsJson,
        mcpToolCard: { artifact: operation.output, headlines: operation.headlines },
      },
      async execute(signal): Promise<ToolExecutionOutput> {
        if (
          files.some((file) => file.kind !== "image") ||
          referencePaths.length > (operation.referenceImages?.maxItems ?? 0)
        ) {
          throw new Error("The selected model does not support these attachments.");
        }
        const approved = await Promise.all(
          referencePaths.map(async (file) =>
            parseManagedGeneratedAssetReference(file)
              ? file
              : (await resolveWorkspaceFileReferencePath(workspaceRoot, file)).absolutePath,
          ),
        );
        const parts: Artifact[] = [];
        const output = await invokeModelTool(
          runtime,
          {
            extensionId: operation.extensionId,
            server,
            toolName,
            args,
            signal,
            ...(argument ? { resolvedPaths: { [argument]: approved } } : {}),
            attachAssets: (assets) => parts.push(...assets),
          },
          { providerId: model.providerId, expectedInstanceHash },
        );
        const summary = output.assets
          .map(({ ref }) => generatedMediaMarkdown(operation.output, ref))
          .join("\n");
        const result = createToolExecutionTextOutput(summary);
        result.artifacts = parts;
        return result;
      },
    };
  };
}
