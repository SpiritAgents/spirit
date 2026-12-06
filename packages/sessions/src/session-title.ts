import {
  USE_SAME_LANGUAGE_AS_USER_MESSAGE_RULE,
  buildSpiritCoreHostPrompt,
  type JsonObject,
} from "@spiritagent/agent-core";
import {
  emptyModelRef,
  findModelByRef,
  type ModelRef,
  type ProviderEntry,
  type SpiritConfigFile,
} from "@spiritagent/config";
import type {
  ModelCapability,
  ProviderAssetRef,
  ProviderJsonSchemaCapability,
  ProviderUserContentPart,
  ResolvedModelProfile,
} from "@spiritagent/provider";

export const SESSION_TITLE_MAX_LENGTH = 40;
export const SESSION_TITLE_FALLBACK_SEED = "New conversation";

export const SESSION_TITLE_JSON_SCHEMA: JsonObject = {
  type: "object",
  additionalProperties: false,
  properties: {
    title: {
      type: "string",
      minLength: 1,
      maxLength: SESSION_TITLE_MAX_LENGTH,
    },
  },
  required: ["title"],
};

export type SessionTitleModelConfig = Pick<
  SpiritConfigFile,
  "activeModel" | "secondaryLanguageModel" | "providers"
>;

export function buildSessionTitlePrompt(
  firstUserMessage: string,
  options?: { hasMedia?: boolean },
): string {
  const hasMedia = options?.hasMedia === true;
  const trimmed = firstUserMessage.trim();
  const message =
    trimmed ||
    (hasMedia
      ? "The user sent media attachments with no text. Generate a title from what you see in the attached images or videos."
      : "(empty)");
  return (
    [
      "Generate a short conversation title for the user message below.",
      'Return JSON only: {"title":"..."}. No Markdown, no explanations, no extra keys.',
      "Rules:",
      `- ${USE_SAME_LANGUAGE_AS_USER_MESSAGE_RULE}`,
      "- Keep it concise (ideally under 12 words).",
      "- No surrounding quotes, hashtags, or trailing punctuation.",
      ...(hasMedia
        ? ["- If images or videos are attached, use what you see in them as primary context."]
        : []),
    ].join("\n") +
    "\n\n[user message]\n" +
    message
  );
}

function truncateSessionTitle(title: string, maxLength: number): string {
  // Count Unicode code points, as JSON Schema does, without slicing a surrogate pair.
  let length = 0;
  let end = 0;
  for (const character of title) {
    if (length === maxLength) {
      return `${title.slice(0, end)}…`;
    }
    length += 1;
    end += character.length;
  }
  return title;
}

export function normalizeGeneratedSessionTitle(raw: string, fallback: string): string {
  const collapsed = raw.trim().replace(/\s+/g, " ");
  if (!collapsed) {
    return fallback;
  }

  const withoutQuotes = collapsed.replace(/^["'「『]+|["'」』]+$/g, "").trim();
  if (!withoutQuotes) {
    return fallback;
  }

  return truncateSessionTitle(withoutQuotes, SESSION_TITLE_MAX_LENGTH);
}

export function deriveSessionTitleFallbackSeed(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) {
    return SESSION_TITLE_FALLBACK_SEED;
  }
  return truncateSessionTitle(trimmed, 28);
}

export function modelSupportsLanguageModel(model: {
  capabilities?: readonly ModelCapability[];
}): boolean {
  return model.capabilities === undefined || model.capabilities.includes("languageModel");
}

function modelCapabilitiesForEntry(
  providers: readonly ProviderEntry[],
  ref: ModelRef | undefined,
  resolveProfile?: (ref: ModelRef) => { capabilities?: readonly ModelCapability[] } | undefined,
): readonly ModelCapability[] | undefined {
  if (!ref) {
    return undefined;
  }
  const external = resolveProfile?.(ref);
  if (external?.capabilities !== undefined) {
    return external.capabilities;
  }
  const found = findModelByRef(providers, ref);
  return found?.model.profile?.capabilities;
}

export function normalizeSecondaryLanguageModel(
  value: ModelRef | undefined,
  config: Pick<SessionTitleModelConfig, "providers">,
  resolveProfile?: (ref: ModelRef) => { capabilities?: readonly ModelCapability[] } | undefined,
): ModelRef | undefined {
  const found = findModelByRef(config.providers, value);
  if (!found || !value) {
    return undefined;
  }
  const capabilities = modelCapabilitiesForEntry(config.providers, value, resolveProfile);
  return modelSupportsLanguageModel(capabilities ? { capabilities } : {}) ? value : undefined;
}

export function resolveSecondaryLanguageModelRef(
  config: SessionTitleModelConfig,
  resolveProfile?: (ref: ModelRef) => { capabilities?: readonly ModelCapability[] } | undefined,
): ModelRef {
  const explicit = normalizeSecondaryLanguageModel(
    config.secondaryLanguageModel,
    config,
    resolveProfile,
  );
  if (explicit) {
    return explicit;
  }

  return config.activeModel ?? emptyModelRef();
}

export function resolveSessionTitleModelRef(
  config: SessionTitleModelConfig,
  options?: {
    needsImage?: boolean;
    needsVideo?: boolean;
    resolveProfile?: (ref: ModelRef) => { capabilities?: readonly ModelCapability[] } | undefined;
  },
): ModelRef {
  const secondary = resolveSecondaryLanguageModelRef(config, options?.resolveProfile);
  const needsImage = options?.needsImage === true;
  const needsVideo = options?.needsVideo === true;
  if (!needsImage && !needsVideo) {
    return secondary;
  }

  if (
    modelRefSupportsMedia(
      config.providers,
      secondary,
      needsImage,
      needsVideo,
      options?.resolveProfile,
    )
  ) {
    return secondary;
  }
  if (
    config.activeModel &&
    modelRefSupportsMedia(
      config.providers,
      config.activeModel,
      needsImage,
      needsVideo,
      options?.resolveProfile,
    )
  ) {
    return config.activeModel;
  }
  return secondary;
}

export async function completeSessionTitle(input: {
  jsonSchema: ProviderJsonSchemaCapability;
  modelName: string;
  profile?: ResolvedModelProfile | undefined;
  providerDisplayName?: string;
  userText: string;
  imagePaths?: readonly string[];
  videoPaths?: readonly string[];
  resolveAssetRef?: (localPath: string, kind: "image" | "video") => ProviderAssetRef;
  fallbackSeedTitle: string;
  signal?: AbortSignal;
}): Promise<{ title: string; modelName: string }> {
  const imagePaths = [...(input.imagePaths ?? [])];
  const videoPaths = [...(input.videoPaths ?? [])];
  const hasMedia = imagePaths.length > 0 || videoPaths.length > 0;
  const resolveAsset =
    input.resolveAssetRef ??
    ((localPath: string, kind: "image" | "video"): ProviderAssetRef => ({
      id: localPath,
      mimeType: kind === "image" ? "image/png" : "video/mp4",
    }));
  const content: ProviderUserContentPart[] = [
    { type: "text", text: buildSessionTitlePrompt(input.userText, { hasMedia }) },
  ];
  for (const imagePath of imagePaths) {
    const ref = resolveAsset(imagePath, "image");
    content.push({
      type: "image",
      asset: ref,
      ...(ref.mimeType ? { mimeType: ref.mimeType } : {}),
    });
  }
  for (const videoPath of videoPaths) {
    const ref = resolveAsset(videoPath, "video");
    content.push({
      type: "video",
      asset: ref,
      ...(ref.mimeType ? { mimeType: ref.mimeType } : {}),
    });
  }

  const response = await input.jsonSchema.generate({
    purpose: "utility",
    model: { name: input.modelName, profile: input.profile },
    system: [buildSpiritCoreHostPrompt(input.modelName, input.providerDisplayName)],
    messages: [{ role: "user", content }],
    schemaName: "session_title",
    schema: SESSION_TITLE_JSON_SCHEMA,
    signal: input.signal ?? new AbortController().signal,
  });

  const rawTitle =
    typeof response.value === "object" &&
    response.value !== null &&
    typeof (response.value as { title?: unknown }).title === "string"
      ? (response.value as { title: string }).title
      : "";

  return {
    title: normalizeGeneratedSessionTitle(rawTitle, input.fallbackSeedTitle),
    modelName: input.modelName,
  };
}

function modelRefSupportsMedia(
  providers: readonly ProviderEntry[],
  ref: ModelRef | undefined,
  needsImage: boolean,
  needsVideo: boolean,
  resolveProfile?: (ref: ModelRef) => { capabilities?: readonly ModelCapability[] } | undefined,
): boolean {
  const found = findModelByRef(providers, ref);
  if (!found || !ref) {
    return false;
  }
  const capabilities = modelCapabilitiesForEntry(providers, ref, resolveProfile) ?? [];
  if (!modelSupportsLanguageModel({ capabilities })) {
    return false;
  }
  if (needsImage && !capabilities.includes("image")) {
    return false;
  }
  if (needsVideo && !capabilities.includes("video")) {
    return false;
  }
  return true;
}
