import { McpServer } from "@modelcontextprotocol/server";
import {
  readSpiritSessionCallToken,
  readSpiritSessionContext,
  SPIRIT_ACCESS_KEY,
  SPIRIT_ACCESS_RESOLVE_METHOD,
  type SpiritExtensionMcpServerContext,
  type SpiritMcpAccessDeclaration,
} from "@spiritagent/extension-sdk";
import { generatedMediaMarkdown } from "@spiritagent/provider";
import { z } from "zod";
import { options } from "./options.js";

const inputSchema = options.extend({
  model: z
    .string()
    .trim()
    .min(1)
    .describe(
      "Exact provider::model ID. Look it up with tools.spirit.models using capability imageGeneration.",
    ),
  prompt: z.string().trim().min(1),
  reference_images: z
    .array(z.string().trim().min(1))
    .min(1)
    .max(10)
    .optional()
    .describe("Local paths or generated image references to edit or use as visual guidance."),
});

export function createServer({ host }: SpiritExtensionMcpServerContext) {
  const server = new McpServer({ name: "image", version: "1.0.0" });
  server.registerTool(
    "generate",
    {
      description:
        "Generate images or edit reference images when the user requests an image. Compose a complete visual prompt before calling.",
      inputSchema,
      annotations: { openWorldHint: true, idempotentHint: false, destructiveHint: false },
      _meta: {
        [SPIRIT_ACCESS_KEY]: {
          perCall: true,
          paths: [{ argument: "reference_images", access: "read" }],
        } satisfies SpiritMcpAccessDeclaration,
      },
    },
    async (_input, ctx) => {
      const meta = ctx.mcpReq["_meta"];
      const session = readSpiritSessionContext(meta);
      const token = readSpiritSessionCallToken(meta);
      if (!session || !token) throw new Error("Missing authorized image generation call.");
      const result = await host.models.invoke(session.sessionId, token);
      const images = result.assets.map((asset) => ({
        image_ref: asset.ref,
        read_file_path: asset.ref,
        embed_markdown: generatedMediaMarkdown("image", asset.ref),
        mime_type: asset.mimeType,
        revised_prompt: asset.revisedPrompt,
      }));
      const output = { model: result.model, images };
      return {
        content: [{ type: "text", text: JSON.stringify(output) }],
        structuredContent: output,
      };
    },
  );
  server.server.fallbackRequestHandler = async (request) => {
    if (request.method !== SPIRIT_ACCESS_RESOLVE_METHOD || request.params?.name !== "generate") {
      throw new Error(`Unsupported request: ${request.method}`);
    }
    return { skip: true };
  };
  return server;
}

export function activate() {
  return { mcpServers: { image: createServer } };
}
