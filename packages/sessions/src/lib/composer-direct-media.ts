import type { ModelRef } from "../types.js";
import { isEmptyModelRef, modelRefsEqual } from "@spiritagent/ui/model-picker/model-ref";

export type DirectMediaTool = "generate_image" | "generate_video";

type ModelWithCapabilities = {
  providerId?: string;
  name: string;
  capabilities?: readonly string[];
};

type ComposerDirectMediaConfig = {
  models: readonly ModelWithCapabilities[];
  imageGenerationModel?: ModelRef;
  videoGenerationModel?: ModelRef;
};

function findModelForRef(
  models: readonly ModelWithCapabilities[],
  ref: ModelRef,
): ModelWithCapabilities | undefined {
  const exact = models.find(
    (model) =>
      model.providerId !== undefined &&
      model.providerId === ref.providerId &&
      model.name === ref.name,
  );
  if (exact) {
    return exact;
  }
  return models.find((model) => model.providerId === undefined && model.name === ref.name);
}

function supportsImageGeneration(model: ModelWithCapabilities): boolean {
  return model.capabilities?.includes("imageGeneration") === true;
}

function supportsVideoGeneration(model: ModelWithCapabilities): boolean {
  return model.capabilities?.includes("videoGeneration") === true;
}

function supportsLanguageModel(model: ModelWithCapabilities): boolean {
  return model.capabilities?.includes("languageModel") === true;
}

export function resolveComposerDirectMediaTool(
  activeModel: ModelRef,
  config: ComposerDirectMediaConfig,
): DirectMediaTool | null {
  if (isEmptyModelRef(activeModel)) {
    return null;
  }

  const matchesVideoSlot =
    config.videoGenerationModel !== undefined &&
    modelRefsEqual(config.videoGenerationModel, activeModel);
  const matchesImageSlot =
    config.imageGenerationModel !== undefined &&
    modelRefsEqual(config.imageGenerationModel, activeModel);

  if (matchesVideoSlot && matchesImageSlot) {
    console.warn(
      "[desktop][composer-direct-media] active model matches both image and video default slots; preferring generate_video",
      { activeModel },
    );
  }

  const profile = findModelForRef(config.models, activeModel);

  if (matchesVideoSlot) {
    if (profile && (profile.capabilities === undefined || supportsVideoGeneration(profile))) {
      return "generate_video";
    }
  }

  if (matchesImageSlot) {
    if (profile && (profile.capabilities === undefined || supportsImageGeneration(profile))) {
      return "generate_image";
    }
  }

  if (profile && !supportsLanguageModel(profile)) {
    if (supportsVideoGeneration(profile)) {
      return "generate_video";
    }
    if (supportsImageGeneration(profile)) {
      return "generate_image";
    }
  }

  return null;
}
