import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { getLlmFetch } from "@spiritagent/agent-core";
import { SPIRIT_CONFIG_SCHEMA_VERSION } from "@spiritagent/config";
import type { KeyringStore } from "@spiritagent/config/credentials";
import {
  isLegacySpiritConfig,
  validateExtensionProviderConfigShell,
  type ExtensionSpiritConfigFile,
} from "@spiritagent/config/provider-config";
import type { HostInstalledExtension } from "@spiritagent/extensions";
import type { ProviderAssetsAccessor, ProviderLogger } from "@spiritagent/provider";
import {
  ProviderAuthorizationOrchestrator,
  ProviderHostRegistry,
} from "@spiritagent/provider-host";

import type { DaemonExtensionRuntime } from "./extension-runtime.js";

const CONFIG_FILE_NAME = "config.json";
export const GENERATED_ASSETS_DIR_NAME = "generated-assets";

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

function extensionForAsset(mimeType: string, filename?: string): string {
  const normalizedMime = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (normalizedMime in MIME_TO_EXT) {
    return MIME_TO_EXT[normalizedMime]!;
  }
  if (filename) {
    const ext = path.extname(filename).toLowerCase();
    if (ext && /^[.a-z0-9]{1,8}$/u.test(ext)) {
      return ext;
    }
  }
  return ".bin";
}

function inferMimeType(filePath: string, fallback?: string): string {
  if (fallback?.trim()) {
    return fallback.trim();
  }
  const ext = path.extname(filePath).toLowerCase();
  return EXT_TO_MIME[ext] ?? "application/octet-stream";
}

/**
 * Host-managed binary asset store injected into provider instances.
 * Reads attachment/workspace refs and persists generated images/videos under
 * `<spiritDataDir>/generated-assets/`.
 */
export function createHostProviderAssetsAccessor(spiritDataDir: string): ProviderAssetsAccessor {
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
      return {
        bytes: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
        mimeType: inferMimeType(resolvedPath, ref.mimeType),
        filename: ref.filename?.trim() || path.basename(resolvedPath),
      };
    },

    async save(data, mimeType, filename) {
      await mkdir(generatedDir, { recursive: true });
      const ext = extensionForAsset(mimeType, filename);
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

function createProviderLogger(log?: (message: string) => void): ProviderLogger {
  if (!log) {
    return {
      debug() {},
      info() {},
      warn() {},
      error() {},
    };
  }
  const emit = (level: string, message: string, data?: Record<string, unknown>) => {
    const suffix = data && Object.keys(data).length > 0 ? ` ${JSON.stringify(data)}` : "";
    log(`[provider-host:${level}] ${message}${suffix}`);
  };
  return {
    debug: (message, data) => emit("debug", message, data),
    info: (message, data) => emit("info", message, data),
    warn: (message, data) => emit("warn", message, data),
    error: (message, data) => emit("error", message, data),
  };
}

export interface DaemonProviderRuntimeOptions {
  spiritDataDir: string;
  extensionRuntime: DaemonExtensionRuntime;
  fetch?: typeof globalThis.fetch;
  assets?: ProviderAssetsAccessor;
  log?: (message: string) => void;
  extensionHost?: unknown;
  keyringStore?: KeyringStore;
  env?: NodeJS.ProcessEnv;
}

export type SpiritConfigReadResult =
  | { kind: "missing" }
  | { kind: "legacy"; raw: Record<string, unknown> }
  | { kind: "extension"; config: ExtensionSpiritConfigFile };

/**
 * Owns the Daemon's single `ProviderHostRegistry` and `ProviderAuthorizationOrchestrator`
 * for a `spiritDataDir`, injecting Spirit's `getLlmFetch()` and host-managed assets store.
 */
export class DaemonProviderRuntime {
  readonly spiritDataDir: string;
  readonly extensionRuntime: DaemonExtensionRuntime;
  readonly registry: ProviderHostRegistry;
  readonly auth: ProviderAuthorizationOrchestrator;
  private disposed = false;

  constructor(options: DaemonProviderRuntimeOptions) {
    this.spiritDataDir = options.spiritDataDir;
    this.extensionRuntime = options.extensionRuntime;
    this.registry = new ProviderHostRegistry({
      spiritDataDir: options.spiritDataDir,
      extensionManager: options.extensionRuntime.manager,
      fetch: options.fetch ?? getLlmFetch(),
      assets: options.assets ?? createHostProviderAssetsAccessor(options.spiritDataDir),
      log: createProviderLogger(options.log),
      ...(options.extensionHost !== undefined ? { extensionHost: options.extensionHost } : {}),
      ...(options.keyringStore !== undefined ? { keyringStore: options.keyringStore } : {}),
      ...(options.env !== undefined ? { env: options.env } : {}),
    });
    this.auth = new ProviderAuthorizationOrchestrator(this.registry);
  }

  /** Reads `config.json` and classifies it as missing, legacy, or extension-provider format. */
  async readConfig(): Promise<SpiritConfigReadResult> {
    const filePath = path.join(this.spiritDataDir, CONFIG_FILE_NAME);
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
      return { kind: "legacy", raw: raw as Record<string, unknown> };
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
        return { kind: "legacy", raw: record };
      }
    }
    return {
      kind: "extension",
      config: validateExtensionProviderConfigShell(raw),
    };
  }

  /**
   * Returns the validated extension-provider config, or an empty shell when `config.json` is
   * missing or still in legacy format (safe for static inspection / MCP gating).
   */
  async readExtensionConfigOrEmpty(): Promise<ExtensionSpiritConfigFile> {
    const read = await this.readConfig();
    if (read.kind === "extension") {
      return read.config;
    }
    return {
      schemaVersion: SPIRIT_CONFIG_SCHEMA_VERSION,
      providers: [],
    };
  }

  /**
   * Precomputes a synchronous `isProviderInstanceConfigured(extensionId, providerId)` predicate
   * across all `requiresProviderInstance` MCP declarations in `extensions` with zero JS activation.
   */
  async buildProviderInstanceConfiguredPredicate(
    extensions: readonly HostInstalledExtension[],
  ): Promise<(extensionId: string, providerId: string) => boolean> {
    const config = await this.readExtensionConfigOrEmpty();
    const checked = new Map<string, boolean>();
    const pairs: Array<{ extensionId: string; providerId: string; key: string }> = [];
    for (const extension of extensions) {
      if (!extension.enabled) {
        continue;
      }
      for (const mcp of extension.manifest.contributes?.mcp ?? []) {
        if (!mcp.requiresProviderInstance) {
          continue;
        }
        const key = `${extension.id}\0${mcp.requiresProviderInstance}`;
        if (!checked.has(key)) {
          checked.set(key, false);
          pairs.push({
            extensionId: extension.id,
            providerId: mcp.requiresProviderInstance,
            key,
          });
        }
      }
    }
    await Promise.all(
      pairs.map(async ({ extensionId, providerId, key }) => {
        const ok = await this.registry.isProviderInstanceConfigured(
          config,
          extensionId,
          providerId,
        );
        checked.set(key, ok);
      }),
    );
    return (extensionId: string, providerId: string) =>
      checked.get(`${extensionId}\0${providerId}`) === true;
  }

  /** Background catalog refresh for configured extension-provider instances (never mutates config.json). */
  async refreshConfiguredCatalogsInBackground(): Promise<void> {
    if (this.disposed) {
      return;
    }
    const read = await this.readConfig();
    if (read.kind !== "extension" || read.config.providers.length === 0) {
      return;
    }
    await this.registry.refreshAllConfiguredCatalogs(read.config);
  }

  /** Disposes all live provider instances cached in this runtime; idempotent. */
  async dispose(): Promise<void> {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    await this.registry.dispose();
  }
}
