import type {
  ResolvedModelProfile,
  ProviderAssetRef,
  ProviderGeneratedMediaItem,
  ProviderModelCapability,
} from "@spiritagent/provider";
import { options } from "./options.js";

export interface ProviderVideoGenerationRequest {
  model: string;
  profile?: ResolvedModelProfile;
  prompt: string;
  durationSeconds?: number;
  resolution?: string;
  aspectRatio?: string;
  referenceImages?: ProviderAssetRef[];
  signal: AbortSignal;
}

export interface ProviderVideoGenerationResult {
  videos: ProviderGeneratedMediaItem[];
}

export interface ProviderVideoGenerationCapability {
  generate(request: ProviderVideoGenerationRequest): Promise<ProviderVideoGenerationResult>;
}

export function bindVideoGeneration(
  implementation: ProviderVideoGenerationCapability,
): ProviderModelCapability {
  return {
    async invoke({ model, profile, prompt, options: input, references, signal }) {
      const parsed = options.parse(input);
      const result = await implementation.generate({
        model,
        profile,
        prompt,
        signal,
        durationSeconds: parsed.duration,
        resolution: parsed.resolution,
        aspectRatio: parsed.aspect_ratio,
        ...(references.length ? { referenceImages: references } : {}),
      });
      return result.videos;
    },
  };
}
