import { z } from "zod";

export const options = z.strictObject({
  size: z
    .string()
    .regex(/^[1-9][0-9]{1,4}x[1-9][0-9]{1,4}$/u)
    .optional()
    .describe("Pixel dimensions, e.g. 1536x1024."),
  count: z.int().min(1).max(10).optional(),
  output_format: z.enum(["webp", "png", "jpeg"]).optional(),
  response_format: z.enum(["b64_json", "url"]).optional(),
  aspect_ratio: z
    .string()
    .trim()
    .regex(/\S/u)
    .optional()
    .describe("Aspect ratio, e.g. 16:9 or 1:1."),
});

// Build the zero-activation catalog from the same schema used at the provider boundary.
export const modelOptions = { imageGeneration: z.toJSONSchema(options, { io: "input" }) };
