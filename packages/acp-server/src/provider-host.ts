import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";

import { getLlmFetch } from "@spiritagent/agent-core";
import { isEmptyModelRef } from "@spiritagent/config";
import type { KeyringStore } from "@spiritagent/config/credentials";
import {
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
import {
  GENERATED_IMAGES_DIR,
  GENERATED_VIDEOS_DIR,
  generatedDirForKind,
  parseManagedGeneratedAssetReference,
} from "@spiritagent/workspace";

const CONFIG_FILE_NAME = "config.json";
const GENERATED_ASSETS_DIR_NAME = "generated-assets";
const ATTACHMENTS_DIR_NAME = "attachments";
const MANAGED_ASSET_ROOT_NAMES = [
  GENERATED_ASSETS_DIR_NAME,
  GENERATED_IMAGES_DIR,
  GENERATED_VIDEOS_DIR,
  ATTACHMENTS_DIR_NAME,
] as const;
const ALLOWLIST_HANDLE_PREFIX = "spirit-asset-handle:";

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
  return {
    kind: "extension",
    config: validateExtensionProviderConfigShell(raw),
  };
}

export type AllowedRequestAssetTarget =
  | { filePath: string; mimeType?: string; filename?: string }
  | { bytes: Uint8Array; mimeType?: string; filename?: string };

export interface AcpProviderAssetsAccessor extends ProviderAssetsAccessor {
  allowRequestAsset(target: AllowedRequestAssetTarget): { id: string; release: () => void };
}

function isPathInsideDirectory(candidate: string, directory: string): boolean {
  const relative = path.relative(directory, candidate);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

async function resolveExistingRealPath(targetPath: string): Promise<string | undefined> {
  try {
    return await realpath(targetPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
}

export function createAcpProviderAssetsAccessor(spiritDataDir: string): AcpProviderAssetsAccessor {
  const resolvedDataDir = path.resolve(spiritDataDir);
  const generatedDir = path.join(resolvedDataDir, GENERATED_ASSETS_DIR_NAME);
  const allowedRoots = MANAGED_ASSET_ROOT_NAMES.map((dirName) =>
    path.join(resolvedDataDir, dirName),
  );
  const allowedHandles = new Map<string, AllowedRequestAssetTarget>();

  async function resolveConfinedPath(
    candidatePath: string,
    roots: readonly string[],
  ): Promise<string> {
    const resolvedCandidate = path.resolve(candidatePath);
    const dataDirReal = await resolveExistingRealPath(resolvedDataDir);
    const candidateRoots = [...roots];
    if (dataDirReal && dataDirReal !== resolvedDataDir) {
      for (const root of roots) {
        const rel = path.relative(resolvedDataDir, root);
        if (!rel.startsWith("..") && !path.isAbsolute(rel)) {
          candidateRoots.push(path.join(dataDirReal, rel));
        }
      }
    }
    if (!candidateRoots.some((root) => isPathInsideDirectory(resolvedCandidate, root))) {
      throw new Error(
        `Provider asset ref is outside allowed host asset directories: ${candidatePath}`,
      );
    }

    const candidateReal = await realpath(resolvedCandidate);
    for (const root of roots) {
      const rootReal = await resolveExistingRealPath(root);
      if (rootReal && isPathInsideDirectory(candidateReal, rootReal)) {
        return candidateReal;
      }
    }
    throw new Error(`Provider asset ref escapes allowed host asset directories: ${candidatePath}`);
  }

  return {
    allowRequestAsset(target) {
      const id = `${ALLOWLIST_HANDLE_PREFIX}${randomUUID()}`;
      allowedHandles.set(id, target);
      return {
        id,
        release: () => {
          allowedHandles.delete(id);
        },
      };
    },
    async read(ref) {
      const targetId = ref.id?.trim();
      if (!targetId) {
        throw new Error("Provider asset ref is missing id.");
      }

      if (targetId.startsWith(ALLOWLIST_HANDLE_PREFIX)) {
        const entry = allowedHandles.get(targetId);
        if (!entry) {
          throw new Error(`Provider asset handle is invalid or expired: ${ref.id}`);
        }
        if ("bytes" in entry) {
          return {
            bytes: entry.bytes,
            mimeType: ref.mimeType?.trim() || entry.mimeType?.trim() || "application/octet-stream",
            filename: ref.filename?.trim() || entry.filename?.trim() || "asset.bin",
          };
        }
        const data = await readFile(entry.filePath);
        const ext = path.extname(entry.filePath).toLowerCase();
        return {
          bytes: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
          mimeType:
            ref.mimeType?.trim() ||
            entry.mimeType?.trim() ||
            EXT_TO_MIME[ext] ||
            "application/octet-stream",
          filename: ref.filename?.trim() || entry.filename?.trim() || path.basename(entry.filePath),
        };
      }

      const managedRef = parseManagedGeneratedAssetReference(targetId);
      let resolvedPath: string;
      if (managedRef) {
        const managedRoot = path.join(resolvedDataDir, generatedDirForKind(managedRef.kind));
        resolvedPath = await resolveConfinedPath(path.join(managedRoot, managedRef.basename), [
          managedRoot,
        ]);
      } else if (path.isAbsolute(targetId)) {
        resolvedPath = await resolveConfinedPath(targetId, allowedRoots);
      } else {
        resolvedPath = await resolveConfinedPath(path.join(generatedDir, targetId), [generatedDir]);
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
  assets: AcpProviderAssetsAccessor;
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
  const assets = createAcpProviderAssetsAccessor(spiritDataDir);
  const registry = new ProviderHostRegistry({
    spiritDataDir,
    extensionManager,
    fetch: options.fetch ?? (((input, init) => getLlmFetch()(input, init)) as typeof fetch),
    assets,
    ...(options.keyringStore !== undefined ? { keyringStore: options.keyringStore } : {}),
    ...(options.env !== undefined ? { env: options.env } : {}),
  });
  return {
    extensionStateStore,
    extensionManager,
    registry,
    assets,
    async dispose() {
      await registry.dispose();
      await extensionManager.deactivateAll();
    },
  };
}

/**
 * Checks whether `config.json` has a ready configured provider instance (zero JS activation).
 * Returns `undefined` when config is missing or empty.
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
    await seedAcpBuiltInExtensions(spiritDataDir, embedded.extensionManager);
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
        { ...extConfig, providers: [entry] },
        entry.extensionId,
        entry.provider,
      );
    }

    for (const entry of extConfig.providers) {
      if (entry.enabled === false || entry.models.length === 0) {
        continue;
      }
      const ready = await embedded.registry.isProviderInstanceConfigured(
        { ...extConfig, providers: [entry] },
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
