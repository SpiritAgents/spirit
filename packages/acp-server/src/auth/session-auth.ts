import { hasResolvableExtensionProviderCredentials } from "../provider-host.js";
import type { AcpServerConfig } from "../types.js";
import { AuthState } from "./auth-state.js";

export async function hasResolvableCredentialsAsync(spiritDataDir: string): Promise<boolean> {
  return (await hasResolvableExtensionProviderCredentials(spiritDataDir)) === true;
}

export async function shouldPreAuthenticateFromSharedConfigAsync(
  spiritDataDir: string,
): Promise<boolean> {
  return hasResolvableCredentialsAsync(spiritDataDir);
}

export async function createInitialAuthStateAsync(config: AcpServerConfig): Promise<AuthState> {
  return new AuthState(await shouldPreAuthenticateFromSharedConfigAsync(config.spiritDataDir));
}

export async function canCreateSessionAsync(
  config: AcpServerConfig,
  authState: AuthState,
): Promise<boolean> {
  if (!authState.isAuthenticated()) {
    return false;
  }
  return hasResolvableCredentialsAsync(config.spiritDataDir);
}
