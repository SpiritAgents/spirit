import { z } from "zod";

import {
  DEFAULT_IMAGE_GENERATION_SIZE,
  DEFAULT_VIDEO_GENERATION_DURATION,
  type ImageGenerationRequest,
  type SubagentRequest,
  type VideoGenerationRequest,
} from "./ports.js";

const nonEmptyTrimmedString = z
  .string()
  .transform((value) => value.trim())
  .pipe(z.string().min(1));

const optionalTrimmedString = z
  .string()
  .transform((value) => value.trim())
  .transform((value) => (value.length > 0 ? value : undefined))
  .optional();

const generateImageRequestSchema = z.object({
  name: z.literal("generate_image"),
  prompt: nonEmptyTrimmedString,
  size: optionalTrimmedString,
  count: z
    .number()
    .finite()
    .transform((value) => Math.trunc(value))
    .optional(),
  output_format: z.enum(["webp", "png", "jpeg"]).optional(),
  reasoning_strength: z.enum(["low", "high"]).optional(),
  response_format: z.enum(["b64_json", "url"]).optional(),
  reference_images: z.array(z.unknown()).optional(),
});

const generateVideoRequestSchema = z.object({
  name: z.literal("generate_video"),
  prompt: nonEmptyTrimmedString,
  duration: z.number().finite().optional(),
  aspect_ratio: optionalTrimmedString,
  resolution: optionalTrimmedString,
});

const subagentRequestSchema = z.object({
  name: z.literal("subagent"),
  prompt: nonEmptyTrimmedString,
  model: optionalTrimmedString,
  session_id: optionalTrimmedString,
  sessionId: optionalTrimmedString,
  subagent_type: optionalTrimmedString,
  subagentType: optionalTrimmedString,
  worktree: z.boolean().optional(),
});

const finishTaskRequestSchema = z.object({
  name: z.literal("finish_task"),
  summary: optionalTrimmedString,
});

const runtimeOwnedToolRequestSchema = z.discriminatedUnion("name", [
  generateImageRequestSchema,
  generateVideoRequestSchema,
  subagentRequestSchema,
  finishTaskRequestSchema,
]);

export type RuntimeOwnedToolRequest =
  | { kind: "generate_image"; request: ImageGenerationRequest }
  | { kind: "generate_video"; request: VideoGenerationRequest }
  | { kind: "subagent"; request: SubagentRequest }
  | { kind: "finish_task"; summary: string };

/**
 * Parses a canonical host-parsed tool request if it targets a runtime-owned tool
 * (`generate_image`, `generate_video`, `subagent`, or `finish_task`).
 * Returns `undefined` for non-runtime tools or invalid payloads.
 */
export function parseRuntimeOwnedToolRequest(
  request: unknown,
): RuntimeOwnedToolRequest | undefined {
  const parsed = runtimeOwnedToolRequestSchema.safeParse(request);
  if (!parsed.success) {
    return undefined;
  }

  const data = parsed.data;
  switch (data.name) {
    case "generate_image": {
      const referenceImages =
        data.reference_images !== undefined
          ? data.reference_images.flatMap((item) =>
              typeof item === "string" && item.trim().length > 0 ? [{ path: item.trim() }] : [],
            )
          : undefined;
      return {
        kind: "generate_image",
        request: {
          prompt: data.prompt,
          size: data.size ?? DEFAULT_IMAGE_GENERATION_SIZE,
          ...(data.count !== undefined ? { count: data.count } : {}),
          ...(data.output_format !== undefined ? { outputFormat: data.output_format } : {}),
          ...(data.reasoning_strength !== undefined
            ? { reasoningStrength: data.reasoning_strength }
            : {}),
          ...(data.response_format !== undefined ? { responseFormat: data.response_format } : {}),
          ...(referenceImages !== undefined ? { referenceImages } : {}),
        },
      };
    }

    case "generate_video":
      return {
        kind: "generate_video",
        request: {
          prompt: data.prompt,
          duration: data.duration ?? DEFAULT_VIDEO_GENERATION_DURATION,
          ...(data.aspect_ratio !== undefined ? { aspectRatio: data.aspect_ratio } : {}),
          ...(data.resolution !== undefined ? { resolution: data.resolution } : {}),
        },
      };

    case "subagent": {
      const sessionId = data.session_id ?? data.sessionId;
      const subagentType = data.subagent_type ?? data.subagentType;
      return {
        kind: "subagent",
        request: {
          prompt: data.prompt,
          ...(data.model !== undefined ? { model: data.model } : {}),
          ...(sessionId !== undefined ? { sessionId } : {}),
          ...(subagentType !== undefined ? { subagentType } : {}),
          ...(data.worktree === true ? { worktree: true } : {}),
        },
      };
    }

    case "finish_task":
      return {
        kind: "finish_task",
        summary: data.summary ?? "",
      };
  }
}
