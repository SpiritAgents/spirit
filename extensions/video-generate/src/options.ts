import { z } from "zod";

export const options = z.strictObject({
  duration: z.int().min(4).max(15).optional().describe("Clip duration in seconds."),
  resolution: z.string().trim().regex(/\S/u).optional().describe("Output resolution, e.g. 720p."),
  aspect_ratio: z
    .string()
    .trim()
    .regex(/\S/u)
    .optional()
    .describe("Aspect ratio, e.g. 16:9 or 1:1."),
});

// Build the zero-activation catalog from the same schema used at the provider boundary.
export const modelOptions = { videoGeneration: z.toJSONSchema(options, { io: "input" }) };
