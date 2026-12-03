import type { KeyringStore } from "@spiritagent/config/credentials";
import { product } from "@spiritagent/product";

import { resolveSpiritDataDir } from "../config.js";
import { createEmbeddedAcpProviderHost, seedAcpBuiltInExtensions } from "../provider-host.js";
import {
  runInteractiveProviderSetup,
  type InteractiveProviderSetupResult,
  type SetupPromptAdapter,
} from "./run-interactive-setup.js";

export interface RunProviderSetupOptions {
  spiritDataDir?: string;
  builtInRegistryRoot?: string;
  skipBuiltInSeeding?: boolean;
  keyringStore?: KeyringStore;
  env?: NodeJS.ProcessEnv;
  fetch?: typeof globalThis.fetch;
  prompts?: SetupPromptAdapter;
  openBrowser?: (url: string) => Promise<boolean> | boolean;
  readFileText?: (filePath: string) => string;
  writeLine?: (line: string) => void;
  locale?: string;
  signal?: AbortSignal;
}

/**
 * Boots the embedded provider host, seeds built-in extensions if needed so standalone `spirit-acp`
 * installs work from an empty data directory, runs the interactive `connectForm` + authorization
 * wizard, and persists credentials and `config.json` via `@spiritagent/provider-host`.
 */
export async function runProviderSetup(
  options: RunProviderSetupOptions = {},
): Promise<InteractiveProviderSetupResult> {
  const spiritDataDir = options.spiritDataDir ?? resolveSpiritDataDir();
  const embedded = createEmbeddedAcpProviderHost(spiritDataDir, {
    ...(options.fetch !== undefined ? { fetch: options.fetch } : {}),
    ...(options.keyringStore !== undefined ? { keyringStore: options.keyringStore } : {}),
    ...(options.env !== undefined ? { env: options.env } : {}),
  });

  try {
    if (!options.skipBuiltInSeeding) {
      await seedAcpBuiltInExtensions(
        spiritDataDir,
        embedded.extensionManager,
        options.builtInRegistryRoot !== undefined
          ? { registryRoot: options.builtInRegistryRoot }
          : undefined,
      );
    }

    return await runInteractiveProviderSetup({
      registry: embedded.registry,
      ...(options.prompts !== undefined ? { prompts: options.prompts } : {}),
      ...(options.openBrowser !== undefined ? { openBrowser: options.openBrowser } : {}),
      ...(options.readFileText !== undefined ? { readFileText: options.readFileText } : {}),
      ...(options.writeLine !== undefined ? { writeLine: options.writeLine } : {}),
      ...(options.locale !== undefined ? { locale: options.locale } : {}),
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
    });
  } finally {
    await embedded.dispose();
  }
}

/**
 * Terminal Auth setup entry (`--setup`).
 * Writes provider credentials and config via the shared cross-process-locked `@spiritagent/provider-host` library.
 */
export async function runSetup(options: RunProviderSetupOptions = {}): Promise<void> {
  const writeLine = options.writeLine ?? ((line: string) => console.error(line));
  writeLine(`${product.name} — provider setup\n`);
  try {
    const result = await runProviderSetup({ ...options, writeLine });
    writeLine(
      `\nSetup complete. Active model: ${result.activeModel.name} (${result.contribution.displayName})`,
    );
    writeLine("Return to your ACP client to authenticate and create a session.");
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message !== "Setup cancelled.") {
      writeLine(`Setup failed: ${message}`);
    } else {
      writeLine(message);
    }
    process.exitCode = 1;
  }
}
