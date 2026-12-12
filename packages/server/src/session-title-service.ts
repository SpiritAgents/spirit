import path from "node:path";

import { buildSpiritCoreHostPrompt, type LlmMessage } from "@spiritagent/agent-core";
import { isEmptyModelRef, type ModelRef } from "@spiritagent/config";
import type { ExtensionSpiritConfigFile } from "@spiritagent/config/provider-config";
import { isJsonObject, type ProviderUserContentPart } from "@spiritagent/provider";
import {
  buildSessionTitlePrompt,
  deriveSessionTitleFallbackSeed,
  normalizeGeneratedSessionTitle,
  resolveSessionTitleModelRef,
  SESSION_TITLE_JSON_SCHEMA,
} from "@spiritagent/sessions";
import { parseManagedGeneratedAssetReference } from "@spiritagent/workspace";

import type { DaemonProviderRuntime } from "./provider-runtime.js";
import {
  isFirstUserTurnInHistory,
  mediaPathsFromLatestUserMessage,
} from "./session-title-generation.js";

export interface GeneratedSessionTitle {
  title: string;
  modelName: string;
}

export interface SessionTitleProviderRuntime {
  readExtensionConfigOrEmpty(): Promise<ExtensionSpiritConfigFile>;
  readonly registry: Pick<
    DaemonProviderRuntime["registry"],
    "inspectInstances" | "generateJsonSchema"
  > &
    Partial<Pick<DaemonProviderRuntime["registry"], "refreshCatalog">>;
  readonly assets: Pick<DaemonProviderRuntime["assets"], "allowRequestAsset">;
}

export interface SessionTitleServiceOptions {
  providerRuntime: SessionTitleProviderRuntime;
  warn?: (message: string, detail: string) => void;
}

export interface GenerateSessionTitleInput {
  userText: string;
  imagePaths?: readonly string[];
  videoPaths?: readonly string[];
  signal?: AbortSignal;
}

export interface ScheduleSessionTitleInput {
  sessionId: string;
  history: readonly LlmMessage[];
  userText: string;
  onGenerated: (title: string) => void;
}

/**
 * Generates and manages lifecycle of background LLM display titles for new sessions.
 */
export class SessionTitleService {
  private readonly controllers = new Map<string, AbortController>();
  private readonly tasks = new Set<Promise<void>>();
  private readonly providerRuntime: SessionTitleProviderRuntime;
  private readonly warn: (message: string, detail: string) => void;

  constructor(options: SessionTitleServiceOptions) {
    this.providerRuntime = options.providerRuntime;
    this.warn = options.warn ?? ((message, detail) => console.warn(message, detail));
  }

  async generateTitle(
    input: GenerateSessionTitleInput,
  ): Promise<GeneratedSessionTitle | undefined> {
    const { userText, signal } = input;
    const imagePaths = input.imagePaths ?? [];
    const videoPaths = input.videoPaths ?? [];
    const fallbackSeedTitle = deriveSessionTitleFallbackSeed(userText);

    if (signal?.aborted) {
      return undefined;
    }
    const extConfig = await this.providerRuntime.readExtensionConfigOrEmpty();
    if (signal?.aborted) {
      return undefined;
    }
    if (extConfig.providers.length === 0) {
      return { title: fallbackSeedTitle, modelName: "" };
    }
    let inspected = await this.providerRuntime.registry.inspectInstances(extConfig, "en-US");
    if (signal?.aborted) {
      return undefined;
    }

    const refreshCatalog = this.providerRuntime.registry.refreshCatalog?.bind(
      this.providerRuntime.registry,
    );
    if (refreshCatalog) {
      const candidateRefs = [extConfig.secondaryLanguageModel, extConfig.activeModel].filter(
        (ref): ref is ModelRef => Boolean(ref && !isEmptyModelRef(ref)),
      );
      const instanceIdsToHydrate = new Set<string>();
      for (const ref of candidateRefs) {
        const instance = inspected.find((item) => item.id === ref.providerId);
        if (
          !instance ||
          !instance.enabled ||
          instance.status !== "ready" ||
          !instance.credentialsConfigured
        ) {
          continue;
        }
        const catalogState = instance.catalog?.state;
        const alreadyKnown = instance.models.some((entry) => entry.name === ref.name);
        if (!alreadyKnown && (catalogState === "unloaded" || catalogState === "loading")) {
          instanceIdsToHydrate.add(instance.id);
        }
      }
      if (instanceIdsToHydrate.size > 0) {
        await Promise.allSettled(
          [...instanceIdsToHydrate].map((instanceId) =>
            refreshCatalog(extConfig, instanceId, {
              force: false,
              ...(signal ? { signal } : {}),
            }),
          ),
        );
        if (signal?.aborted) {
          return undefined;
        }
        inspected = await this.providerRuntime.registry.inspectInstances(extConfig, "en-US");
        if (signal?.aborted) {
          return undefined;
        }
      }
    }

    const resolveProfile = (ref: ModelRef) => {
      const item = inspected.find((candidate) => candidate.id === ref.providerId);
      if (!item || !item.enabled || item.status !== "ready") {
        return undefined;
      }
      const entry = item.models.find((candidate) => candidate.name === ref.name);
      if (!entry) {
        return undefined;
      }
      return entry.profile?.capabilities !== undefined
        ? { capabilities: entry.profile.capabilities }
        : {};
    };
    const targetRef = resolveSessionTitleModelRef(extConfig, {
      needsImage: imagePaths.length > 0,
      needsVideo: videoPaths.length > 0,
      resolveProfile,
    });
    if (!targetRef || isEmptyModelRef(targetRef)) {
      return { title: fallbackSeedTitle, modelName: "" };
    }

    const instance = inspected.find((item) => item.id === targetRef.providerId);
    const defaultDisplayName = instance?.contribution?.defaultDisplayName ?? targetRef.providerId;
    const targetCapabilities = resolveProfile(targetRef)?.capabilities ?? [];
    const includedImagePaths = targetCapabilities.includes("image") ? imagePaths : [];
    const includedVideoPaths = targetCapabilities.includes("video") ? videoPaths : [];
    const hasMedia = includedImagePaths.length > 0 || includedVideoPaths.length > 0;
    const releases: Array<() => void> = [];

    const toAssetId = (filePath: string): string => {
      const trimmed = filePath.trim();
      if (!trimmed || parseManagedGeneratedAssetReference(trimmed) || !path.isAbsolute(trimmed)) {
        return trimmed;
      }
      const handle = this.providerRuntime.assets.allowRequestAsset({ filePath: trimmed });
      releases.push(handle.release);
      return handle.id;
    };

    try {
      const userParts: ProviderUserContentPart[] = [
        { type: "text", text: buildSessionTitlePrompt(userText, { hasMedia }) },
        ...includedImagePaths.map((imgPath): ProviderUserContentPart => ({
          type: "image",
          asset: { id: toAssetId(imgPath) },
        })),
        ...includedVideoPaths.map((vidPath): ProviderUserContentPart => ({
          type: "video",
          asset: { id: toAssetId(vidPath) },
        })),
      ];
      const generated = await this.providerRuntime.registry.generateJsonSchema(extConfig, {
        instanceId: targetRef.providerId,
        modelName: targetRef.name,
        purpose: "utility",
        system: [buildSpiritCoreHostPrompt(targetRef.name, defaultDisplayName)],
        messages: [{ role: "user", content: userParts }],
        schemaName: "session_title",
        schema: SESSION_TITLE_JSON_SCHEMA,
        knobsOverride: {},
        ...(signal ? { signal } : {}),
      });
      if (signal?.aborted) {
        return undefined;
      }
      const rawTitle =
        isJsonObject(generated.value) && typeof generated.value["title"] === "string"
          ? generated.value["title"]
          : "";
      return {
        title: normalizeGeneratedSessionTitle(rawTitle, fallbackSeedTitle),
        modelName: targetRef.name,
      };
    } finally {
      for (const release of releases) {
        release();
      }
    }
  }

  scheduleIfNeeded(input: ScheduleSessionTitleInput): void {
    if (!isFirstUserTurnInHistory(input.history)) {
      return;
    }
    const { imagePaths, videoPaths } = mediaPathsFromLatestUserMessage(input.history);
    const { sessionId, userText, onGenerated } = input;
    this.controllers.get(sessionId)?.abort();
    const controller = new AbortController();
    this.controllers.set(sessionId, controller);

    const task = this.generateTitle({
      userText,
      imagePaths,
      videoPaths,
      signal: controller.signal,
    })
      .then((result) => {
        if (!result || controller.signal.aborted) {
          return;
        }
        onGenerated(result.title);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) {
          return;
        }
        this.warn(
          "[session-title] generation failed:",
          error instanceof Error ? error.message : String(error),
        );
      })
      .finally(() => {
        if (this.controllers.get(sessionId) === controller) {
          this.controllers.delete(sessionId);
        }
        this.tasks.delete(task);
      });
    this.tasks.add(task);
  }

  cancel(sessionId: string): void {
    this.controllers.get(sessionId)?.abort();
    this.controllers.delete(sessionId);
  }

  async shutdown(): Promise<void> {
    for (const controller of this.controllers.values()) {
      controller.abort();
    }
    this.controllers.clear();
    await Promise.allSettled(this.tasks);
  }
}
