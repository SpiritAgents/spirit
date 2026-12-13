import { product } from "@spiritagent/product";

export type SpiritCliShell = "unix" | "powershell";

export const SPIRIT_CLI_INSTALL_CURL = `curl -fsSL ${product.websiteOrigin}/install | bash`;

export const SPIRIT_CLI_INSTALL_POWERSHELL = `irm ${product.websiteOrigin}/install.ps1 | iex`;

export function defaultSpiritCliShellForPlatform(
  platform: "macOS" | "Windows" | "Linux" | null,
): SpiritCliShell {
  return platform === "Windows" ? "powershell" : "unix";
}

export function resolveSpiritCliInstallCommandForShell(shell: SpiritCliShell): string {
  return shell === "powershell" ? SPIRIT_CLI_INSTALL_POWERSHELL : SPIRIT_CLI_INSTALL_CURL;
}
