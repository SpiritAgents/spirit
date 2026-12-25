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
      "Exact provider::model ID. Look it up with tools.spirit.models using capability videoGeneration.",
    ),
  prompt: z.string().trim().min(1),
  reference_images: z
    .array(z.string().trim().min(1))
    .min(1)
    .max(7)
    .optional()
    .describe("Local paths or generated images for models supporting visual references."),
});

export function createServer({ host }: SpiritExtensionMcpServerContext) {
  const server = new McpServer({ name: "video", version: "1.0.0" });
  server.registerTool(
    "generate",
    {
      description:
        "Generate a video when the user requests a clip. Describe the subject, motion, camera and style in the prompt.",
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
      if (!session || !token) throw new Error("Missing authorized video generation call.");
      const result = await host.models.invoke(session.sessionId, token);
      const videos = result.assets.map((asset) => ({
        video_ref: asset.ref,
        read_file_path: asset.ref,
        embed_markdown: generatedMediaMarkdown("video", asset.ref),
        mime_type: asset.mimeType,
        revised_prompt: asset.revisedPrompt,
      }));
      const output = { model: result.model, videos };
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
  return { mcpServers: { video: createServer } };
}
