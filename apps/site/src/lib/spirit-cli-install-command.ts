import { detectSpiritDownloadPlatform } from "@/lib/spirit-download-platform";
import {
  defaultSpiritCliShellForPlatform,
  resolveSpiritCliInstallCommandForShell,
  SPIRIT_CLI_INSTALL_CURL,
  SPIRIT_CLI_INSTALL_POWERSHELL,
  type SpiritCliShell,
} from "@/lib/spirit-cli-shell";

export {
  defaultSpiritCliShellForPlatform,
  resolveSpiritCliInstallCommandForShell,
  SPIRIT_CLI_INSTALL_CURL,
  SPIRIT_CLI_INSTALL_POWERSHELL,
  type SpiritCliShell,
};

export function defaultSpiritCliShell(
  platform: ReturnType<typeof detectSpiritDownloadPlatform> | "auto" = "auto",
): SpiritCliShell {
  const resolved = platform === "auto" ? detectSpiritDownloadPlatform() : platform;
  return defaultSpiritCliShellForPlatform(resolved);
}

/** Returns the one-liner install command for the current (or given) platform. */
export function resolveSpiritCliInstallCommand(
  platform: ReturnType<typeof detectSpiritDownloadPlatform> | "auto" = "auto",
): string {
  return resolveSpiritCliInstallCommandForShell(defaultSpiritCliShell(platform));
}
