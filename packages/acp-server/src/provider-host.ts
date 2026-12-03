import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { getLlmFetch } from "@spiritagent/agent-core";
import { isEmptyModelRef } from "@spiritagent/config";
import type { KeyringStore } from "@spiritagent/config/credentials";
import {
  isLegacySpiritConfig,
  validateExtensionProviderConfigShell,
  type ExtensionSpiritConfigFile,
} from "@spiritagent/config/provider-config";
import {
  createHostExtensionManager,
  ensureBuiltInExtensions,
  ensureBuiltInSkills,
  ensurePersonalMarketplace,
  resolveBuiltInRegistryRoot,
  type HostExtensionManager,
} from "@spiritagent/extensions";
import {
  createKeyringExtensionStateStore,
  type ExtensionStateStore,
} from "@spiritagent/extensions/storage";
import type { ProviderAssetsAccessor } from "@spiritagent/provider";
import { ProviderHostRegistry } from "@spiritagent/provider-host";

const CONFIG_FILE_NAME = "config.json";
const GENERATED_ASSETS_DIR_NAME = "generated-assets";

const MIME_TO_EXT: Readonly<Record<string, string>> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "video/mp4": ".mp4",
  "video/webm": ".webm",
  "audio/mpeg": ".mp3",
  "audio/wav": ".wav",
  "application/pdf": ".pdf",
};

const EXT_TO_MIME: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".pdf": "application/pdf",
};

export type AcpConfigMode =
  | { kind: "missing" }
  | { kind: "legacy" }
  | { kind: "extension"; config: ExtensionSpiritConfigFile };

export async function readAcpConfigMode(spiritDataDir: string): Promise<AcpConfigMode> {
  const filePath = path.join(spiritDataDir, CONFIG_FILE_NAME);
  let rawText: string;
  try {
    rawText = await readFile(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { kind: "missing" };
    }
    throw error;
  }
  const raw = JSON.parse(rawText) as unknown;
  if (isLegacySpiritConfig(raw)) {
    return { kind: "legacy" };
  }
  if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
    const record = raw as Record<string, unknown>;
    const providers = record["providers"];
    const rawActive = record["activeModel"];
    const hasLegacyEmptyActive =
      typeof rawActive === "object" &&
      rawActive !== null &&
      !Array.isArray(rawActive) &&
      typeof (rawActive as Record<string, unknown>)["providerId"] === "string" &&
      ((rawActive as Record<string, unknown>)["providerId"] as string).trim() === "" &&
      typeof (rawActive as Record<string, unknown>)["name"] === "string" &&
      ((rawActive as Record<string, unknown>)["name"] as string).trim() === "";
    if (Array.isArray(providers) && providers.length === 0 && hasLegacyEmptyActive) {
      return { kind: "legacy" };
    }
  }
  return {
    kind: "extension",
    config: validateExtensionProviderConfigShell(raw),
  };
}

export function createAcpProviderAssetsAccessor(spiritDataDir: string): ProviderAssetsAccessor {
  const generatedDir = path.resolve(spiritDataDir, GENERATED_ASSETS_DIR_NAME);
  return {
    async read(ref) {
      const targetId = ref.id?.trim();
      if (!targetId) {
        throw new Error("Provider asset ref is missing id.");
      }
      let resolvedPath: string;
      if (path.isAbsolute(targetId)) {
        resolvedPath = path.resolve(targetId);
      } else {
        resolvedPath = path.resolve(generatedDir, targetId);
        if (
          resolvedPath !== generatedDir &&
          !resolvedPath.startsWith(`${generatedDir}${path.sep}`)
        ) {
          throw new Error(`Provider asset ref escapes generated assets directory: ${ref.id}`);
        }
      }
      const data = await readFile(resolvedPath);
      const ext = path.extname(resolvedPath).toLowerCase();
      return {
        bytes: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
        mimeType: ref.mimeType?.trim() || EXT_TO_MIME[ext] || "application/octet-stream",
        filename: ref.filename?.trim() || path.basename(resolvedPath),
      };
    },
    async save(data, mimeType, filename) {
      await mkdir(generatedDir, { recursive: true });
      const normalizedMime = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
      const ext =
        MIME_TO_EXT[normalizedMime] ??
        (filename && /^[.a-z0-9]{1,8}$/iu.test(path.extname(filename))
          ? path.extname(filename).toLowerCase()
          : ".bin");
      const generatedName = `${randomUUID()}${ext}`;
      const targetPath = path.join(generatedDir, generatedName);
      await writeFile(targetPath, data);
      return {
        id: targetPath,
        mimeType,
        filename: filename?.trim() || generatedName,
      };
    },
  };
}

export interface EmbeddedAcpProviderHost {
  extensionStateStore: ExtensionStateStore;
  extensionManager: HostExtensionManager;
  registry: ProviderHostRegistry;
  dispose(): Promise<void>;
}

export interface EmbeddedAcpProviderHostOptions {
  fetch?: typeof globalThis.fetch;
  keyringStore?: KeyringStore;
  env?: NodeJS.ProcessEnv;
}

/**
 * Seeds built-in skills, personal marketplace, and default-installed built-in extensions so a
 * standalone `spirit-acp` install with an empty `SPIRIT_DATA_DIR` works from scratch.
 */
export async function seedAcpBuiltInExtensions(
  spiritDataDir: string,
  extensionManager: Pick<HostExtensionManager, "list">,
  options: { registryRoot?: string } = {},
): Promise<void> {
  await ensureBuiltInSkills(spiritDataDir);
  await ensurePersonalMarketplace(spiritDataDir);
  if (options.registryRoot !== undefined) {
    await ensureBuiltInExtensions({
      spiritDataDir,
      hostKind: "cli",
      manager: extensionManager,
      registryRoot: options.registryRoot,
    });
    return;
  }
  const builtInRoot = resolveBuiltInRegistryRoot();
  if (!existsSync(builtInRoot)) {
    return;
  }
  await ensureBuiltInExtensions({
    spiritDataDir,
    hostKind: "cli",
    manager: extensionManager,
  });
}

/**
 * Boots an in-process `HostExtensionManager` + `ProviderHostRegistry` sharing `<spiritDataDir>/extensions/`,
 * `<spiritDataDir>/provider-models/`, and cross-process `O_EXCL` credential locks with Daemon.
 */
export function createEmbeddedAcpProviderHost(
  spiritDataDir: string,
  options: EmbeddedAcpProviderHostOptions = {},
): EmbeddedAcpProviderHost {
  const extensionStateStore = createKeyringExtensionStateStore({
    spiritDataDir,
    hostKind: "cli",
  });
  const extensionManager = createHostExtensionManager({
    spiritDataDir,
    hostKind: "cli",
    stateStore: extensionStateStore,
  });
  const registry = new ProviderHostRegistry({
    spiritDataDir,
    extensionManager,
    fetch: options.fetch ?? getLlmFetch(),
    assets: createAcpProviderAssetsAccessor(spiritDataDir),
    ...(options.keyringStore !== undefined ? { keyringStore: options.keyringStore } : {}),
    ...(options.env !== undefined ? { env: options.env } : {}),
  });
  return {
    extensionStateStore,
    extensionManager,
    registry,
    async dispose() {
      await registry.dispose();
      await extensionManager.deactivateAll();
    },
  };
}

/**
 * Checks whether an extension-provider `config.json` has a ready configured provider instance
 * (zero JS activation). Returns `undefined` when config is missing/legacy/empty so callers can
 * fall back to legacy credential checks.
 */
export async function hasResolvableExtensionProviderCredentials(
  spiritDataDir: string,
): Promise<boolean | undefined> {
  let mode: AcpConfigMode;
  try {
    mode = await readAcpConfigMode(spiritDataDir);
  } catch {
    return undefined;
  }
  if (mode.kind !== "extension" || mode.config.providers.length === 0) {
    return undefined;
  }

  const embedded = createEmbeddedAcpProviderHost(spiritDataDir);
  try {
    const extConfig = mode.config;
    const active = extConfig.activeModel;
    if (active && !isEmptyModelRef(active)) {
      const entry = extConfig.providers.find(
        (candidate) =>
          candidate.id === active.providerId &&
          candidate.enabled !== false &&
          candidate.models.some((m) => m.name === active.name),
      );
      if (!entry) {
        return false;
      }
      return embedded.registry.isProviderInstanceConfigured(
        extConfig,
        entry.extensionId,
        entry.provider,
      );
    }

    for (const entry of extConfig.providers) {
      if (entry.enabled === false || entry.models.length === 0) {
        continue;
      }
      const ready = await embedded.registry.isProviderInstanceConfigured(
        extConfig,
        entry.extensionId,
        entry.provider,
      );
      if (ready) {
        return true;
      }
    }
    return false;
  } finally {
    await embedded.dispose();
  }
}
