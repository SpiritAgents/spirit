import {
  createLlmImageContentPart,
  createLlmTextContentPart,
  createLlmVideoContentPart,
  type AgentRuntimeOptions,
  type JsonValue,
  type ToolAgentState,
  type ProviderRuntimeConfig,
  type ToolExecutionOutput,
} from "@spiritagent/agent-core";
import { isEmptyModelRef } from "@spiritagent/config";
import type { ProviderAssetRef } from "@spiritagent/provider";
import {
  generatedImageMarkdownRef,
  generatedVideoMarkdownRef,
  parseManagedGeneratedAssetReference,
} from "@spiritagent/workspace";

import type { DaemonProviderRuntime } from "../provider-runtime.js";

type RuntimeMediaGenerators = Pick<
  AgentRuntimeOptions<ProviderRuntimeConfig, ToolAgentState, JsonValue>,
  "generateImage" | "generateVideo"
>;

export type MediaGeneratorProviderRuntime = Pick<
  DaemonProviderRuntime,
  "readExtensionConfigOrEmpty"
> & {
  readonly registry: Pick<DaemonProviderRuntime["registry"], "generateImage" | "generateVideo">;
  readonly assets: Pick<DaemonProviderRuntime["assets"], "allowRequestAsset">;
};

export function createRuntimeMediaGenerators(
  providerRuntime: MediaGeneratorProviderRuntime,
): Required<RuntimeMediaGenerators> {
  return {
    generateImage: async (request): Promise<ToolExecutionOutput> => {
      const freshConfig = await providerRuntime.readExtensionConfigOrEmpty();
      const target = freshConfig.imageGenerationModel;
      if (!target || isEmptyModelRef(target)) {
        throw new Error("No image generation model configured.");
      }
      const releases: Array<() => void> = [];
      try {
        const referenceImages: ProviderAssetRef[] = [];
        for (const ref of request.referenceImages ?? []) {
          if (ref.path) {
            if (parseManagedGeneratedAssetReference(ref.path)) {
              referenceImages.push({
                id: ref.path,
                ...(ref.mediaType ? { mimeType: ref.mediaType } : {}),
                ...(ref.filename ? { filename: ref.filename } : {}),
              });
            } else {
              const handle = providerRuntime.assets.allowRequestAsset({
                filePath: ref.path,
                ...(ref.mediaType ? { mimeType: ref.mediaType } : {}),
                ...(ref.filename ? { filename: ref.filename } : {}),
              });
              releases.push(handle.release);
              referenceImages.push({
                id: handle.id,
                ...(ref.mediaType ? { mimeType: ref.mediaType } : {}),
                ...(ref.filename ? { filename: ref.filename } : {}),
              });
            }
          } else if (ref.data) {
            const handle = providerRuntime.assets.allowRequestAsset({
              bytes: ref.data,
              ...(ref.mediaType ? { mimeType: ref.mediaType } : {}),
              ...(ref.filename ? { filename: ref.filename } : {}),
            });
            releases.push(handle.release);
            referenceImages.push({
              id: handle.id,
              ...(ref.mediaType ? { mimeType: ref.mediaType } : {}),
              ...(ref.filename ? { filename: ref.filename } : {}),
            });
          }
        }
        const generated = await providerRuntime.registry.generateImage(freshConfig, {
          instanceId: target.providerId,
          model: target.name,
          prompt: request.prompt,
          size: request.size,
          ...(request.count !== undefined ? { count: request.count } : {}),
          ...(request.outputFormat !== undefined ? { outputFormat: request.outputFormat } : {}),
          ...(referenceImages.length > 0 ? { referenceImages } : {}),
        });
        if (generated.images.length === 0) {
          return {
            content: [createLlmTextContentPart("No images were generated.")],
            summaryText: "No images were generated.",
          };
        }
        const blocks = generated.images.map((item) => {
          const markdownRef = generatedImageMarkdownRef(item.asset.id);
          const lines = [
            "[generated image]",
            `image_ref: ${markdownRef}`,
            `read_file_path: ${markdownRef}`,
            `embed_markdown: ![Generated image](${markdownRef})`,
            ...(item.asset.mimeType ? [`mime_type: ${item.asset.mimeType}`] : []),
            `model: ${target.name}`,
          ];
          return {
            summary: lines.join("\n"),
            path: item.asset.id,
          };
        });
        const summary = blocks.map((block) => block.summary).join("\n\n");
        return {
          content: blocks.flatMap((block) => [
            createLlmTextContentPart(block.summary),
            createLlmImageContentPart(block.path),
          ]),
          summaryText: summary,
        };
      } finally {
        for (const release of releases) {
          release();
        }
      }
    },

    generateVideo: async (request): Promise<ToolExecutionOutput> => {
      const freshConfig = await providerRuntime.readExtensionConfigOrEmpty();
      const target = freshConfig.videoGenerationModel;
      if (!target || isEmptyModelRef(target)) {
        throw new Error("No video generation model configured.");
      }
      const generated = await providerRuntime.registry.generateVideo(freshConfig, {
        instanceId: target.providerId,
        model: target.name,
        prompt: request.prompt,
        ...(request.duration !== undefined ? { durationSeconds: request.duration } : {}),
        ...(request.aspectRatio !== undefined ? { aspectRatio: request.aspectRatio } : {}),
        ...(request.resolution !== undefined ? { resolution: request.resolution } : {}),
      });
      if (generated.videos.length === 0) {
        return {
          content: [createLlmTextContentPart("No videos were generated.")],
          summaryText: "No videos were generated.",
        };
      }
      const blocks = generated.videos.map((item) => {
        const markdownRef = generatedVideoMarkdownRef(item.asset.id);
        const lines = [
          "[generated video]",
          `video_ref: ${markdownRef}`,
          `read_file_path: ${markdownRef}`,
          `embed_markdown: <video src="${markdownRef}" controls></video>`,
          ...(item.asset.mimeType ? [`mime_type: ${item.asset.mimeType}`] : []),
          `model: ${target.name}`,
          ...(request.duration !== undefined ? [`duration: ${request.duration}`] : []),
          ...(request.aspectRatio ? [`aspect_ratio: ${request.aspectRatio}`] : []),
          ...(request.resolution ? [`resolution: ${request.resolution}`] : []),
        ];
        return {
          summary: lines.join("\n"),
          path: item.asset.id,
        };
      });
      const summary = blocks.map((block) => block.summary).join("\n\n");
      return {
        content: blocks.flatMap((block) => [
          createLlmTextContentPart(block.summary),
          createLlmVideoContentPart(block.path),
        ]),
        summaryText: summary,
      };
    },
  };
}
