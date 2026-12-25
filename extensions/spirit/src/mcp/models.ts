import { fromJsonSchema, type McpServer } from "@modelcontextprotocol/server";
import {
  readSpiritSessionContext,
  SPIRIT_CODE_MODE_KEY,
  type SpiritCatalogModel,
  type SpiritExtensionMcpServerContext,
} from "@spiritagent/extension-sdk";

const DEFAULT_LIMIT = 20;

function describeModel({
  id,
  ref,
  providerDisplayName,
  profile,
  preferences,
  operations,
}: SpiritCatalogModel) {
  const { effort, thinking, serviceTiers, modes } = profile ?? {};
  return {
    id,
    display_name: profile?.displayName || ref.name,
    provider: providerDisplayName,
    source: profile?.source ?? "unknown",
    ...(operations
      ? {
          operations: operations.map(({ tool, ...info }) => ({
            ...info,
            ...(tool.jsPath ? { tool: `tools.${tool.jsPath}` } : {}),
          })),
        }
      : {}),
    ...(profile?.description ? { description: profile.description } : {}),
    capabilities: profile?.capabilities ?? ["languageModel"],
    ...(profile?.contextLength ? { context_length: profile.contextLength } : {}),
    ...(profile?.outputLimit ? { output_limit: profile.outputLimit } : {}),
    options: {
      ...(effort ? { effort } : {}),
      ...(thinking ? { thinking } : {}),
      ...(serviceTiers?.length ? { service_tier: serviceTiers } : {}),
      ...(modes?.length ? { mode: modes } : {}),
    },
    ...(Object.keys(preferences).length
      ? {
          preferences: {
            ...(preferences.effort ? { effort: preferences.effort } : {}),
            ...(preferences.thinkingEnabled !== undefined
              ? { thinking: preferences.thinkingEnabled }
              : {}),
            ...(preferences.serviceTier ? { service_tier: preferences.serviceTier } : {}),
            ...(preferences.mode ? { mode: preferences.mode } : {}),
          },
        }
      : {}),
    ...(profile?.pricing ? { pricing: profile.pricing } : {}),
    ...(profile?.dataPolicy ? { data_policy: profile.dataPolicy } : {}),
    ...(profile?.audioInputSupport ? { audio_input_support: profile.audioInputSupport } : {}),
    ...(profile?.applyPatch !== undefined ? { apply_patch: profile.applyPatch } : {}),
  };
}

export function registerModelsTool(server: McpServer, { host }: SpiritExtensionMcpServerContext) {
  server.registerTool(
    "models",
    {
      description:
        "Find exact model IDs, options, limits and pricing. Filter by capability such as languageModel, image, video or audio (inputs), imageGeneration or videoGeneration. Returns 20 by default. Continue with next_offset.",
      inputSchema: fromJsonSchema<Record<string, unknown>>({
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "Search model IDs, names, providers and descriptions.",
          },
          capability: { type: "string", minLength: 1 },
          limit: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
          offset: { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
        },
        additionalProperties: false,
      } as never),
      annotations: { readOnlyHint: true, openWorldHint: false, idempotentHint: true },
      _meta: { [SPIRIT_CODE_MODE_KEY]: { eager: true } },
    },
    async (args: Record<string, unknown>, ctx) => {
      const { query = "", capability, limit = DEFAULT_LIMIT, offset = 0 } = args;
      if (
        typeof query !== "string" ||
        (capability !== undefined && (typeof capability !== "string" || !capability.trim())) ||
        typeof limit !== "number" ||
        !Number.isSafeInteger(limit) ||
        limit < 1 ||
        typeof offset !== "number" ||
        !Number.isSafeInteger(offset) ||
        offset < 0
      )
        throw new Error("Invalid model catalog query.");
      const search = query.trim().toLowerCase();
      const filter = capability?.trim().toLowerCase();
      const session = readSpiritSessionContext(ctx.mcpReq["_meta"]);
      const rows = (await host.models.list(session?.sessionId)).filter(
        ({ id, providerDisplayName, profile }) => {
          if (
            filter &&
            !(profile?.capabilities ?? ["languageModel"]).some((id) => id.toLowerCase() === filter)
          )
            return false;
          return (
            !search ||
            [id, providerDisplayName, profile?.displayName, profile?.description].some((value) =>
              value?.toLowerCase().includes(search),
            )
          );
        },
      );
      const models = rows.slice(offset, offset + limit).map(describeModel);
      const end = offset + models.length;
      const payload = {
        total: rows.length,
        offset,
        ...(end < rows.length ? { next_offset: end } : {}),
        models,
      };
      return {
        content: [{ type: "text" as const, text: JSON.stringify(payload) }],
        structuredContent: payload,
      };
    },
  );
}
