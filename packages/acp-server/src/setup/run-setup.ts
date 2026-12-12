import { product } from "@spiritagent/product";

import { resolveSpiritDataDir } from "../config.js";
import { AcpDaemonConnection, type AcpDaemonConnector } from "../daemon-client.js";
import {
  runInteractiveProviderSetup,
  type InteractiveProviderSetupResult,
  type ProviderSetupRpcCaller,
  type SetupPromptAdapter,
} from "./run-interactive-setup.js";

export interface RunProviderSetupOptions {
  spiritDataDir?: string;
  /** Optional pre-connected Daemon RPC caller (primarily for tests). */
  rpc?: ProviderSetupRpcCaller;
  /** Optional Daemon connector override (primarily for tests). */
  connect?: AcpDaemonConnector;
  prompts?: SetupPromptAdapter;
  openBrowser?: (url: string) => Promise<boolean> | boolean;
  readFileText?: (filePath: string) => string;
  writeLine?: (line: string) => void;
  locale?: string;
  signal?: AbortSignal;
}

/**
 * Connects to (or spawns) the shared Spirit Server daemon, ensures built-in extensions are seeded,
 * runs the interactive `connectForm` + authorization wizard, and persists credentials and
 * `config.json` through Daemon `provider.*` RPCs.
 */
export async function runProviderSetup(
  options: RunProviderSetupOptions = {},
): Promise<InteractiveProviderSetupResult> {
  const spiritDataDir = options.spiritDataDir ?? resolveSpiritDataDir();
  const ownedConnection = options.rpc
    ? undefined
    : new AcpDaemonConnection({
        dataDir: spiritDataDir,
        ...(options.connect !== undefined ? { connect: options.connect } : {}),
      });
  const rpc: ProviderSetupRpcCaller = options.rpc ?? ownedConnection!;

  try {
    await rpc.call("host.ensureBuiltInExtensions", {});
    return await runInteractiveProviderSetup({
      rpc,
      ...(options.prompts !== undefined ? { prompts: options.prompts } : {}),
      ...(options.openBrowser !== undefined ? { openBrowser: options.openBrowser } : {}),
      ...(options.readFileText !== undefined ? { readFileText: options.readFileText } : {}),
      ...(options.writeLine !== undefined ? { writeLine: options.writeLine } : {}),
      ...(options.locale !== undefined ? { locale: options.locale } : {}),
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
    });
  } finally {
    ownedConnection?.close();
  }
}

/**
 * Terminal Auth setup entry (`--setup`).
 * Delegates provider setup and credential persistence to Spirit Server Daemon RPCs.
 */
export async function runSetup(options: RunProviderSetupOptions = {}): Promise<void> {
  const writeLine = options.writeLine ?? ((line: string) => console.error(line));
  writeLine(`${product.name} — provider setup\n`);
  try {
    const result = await runProviderSetup({ ...options, writeLine });
    if (result.activeModel) {
      writeLine(
        `\nSetup complete. Active model: ${result.activeModel.name} (${result.contribution.displayName})`,
      );
    } else {
      writeLine(
        `\nSetup complete for ${result.contribution.displayName}. No models were discovered from its catalog yet.`,
      );
    }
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
