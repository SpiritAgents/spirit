import type {
  ResolvedModelProfile,
  ProviderAssetRef,
  ProviderGeneratedMediaItem,
  ProviderModelCapability,
} from "@spiritagent/provider";
import { options } from "./options.js";

export interface ProviderImageGenerationRequest {
  model: string;
  profile?: ResolvedModelProfile;
  prompt: string;
  size?: string;
  count?: number;
  outputFormat?: string;
  responseFormat?: string;
  aspectRatio?: string;
  referenceImages?: ProviderAssetRef[];
  signal: AbortSignal;
}

export interface ProviderImageGenerationResult {
  images: ProviderGeneratedMediaItem[];
}

export interface ProviderImageGenerationCapability {
  generate(request: ProviderImageGenerationRequest): Promise<ProviderImageGenerationResult>;
}

export function bindImageGeneration(
  implementation: ProviderImageGenerationCapability,
): ProviderModelCapability {
  return {
    async invoke({ model, profile, prompt, options: input, references, signal }) {
      const parsed = options.parse(input);
      const result = await implementation.generate({
        model,
        profile,
        prompt,
        signal,
        size: parsed.size,
        count: parsed.count,
        outputFormat: parsed.output_format,
        responseFormat: parsed.response_format,
        aspectRatio: parsed.aspect_ratio,
        ...(references.length ? { referenceImages: references } : {}),
      });
      return result.images;
    },
  };
}
