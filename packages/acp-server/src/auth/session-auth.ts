import { hasResolvableCredentials } from "@spiritagent/config/credentials";
import { hasResolvableExtensionProviderCredentials } from "../provider-host.js";
import type { AcpServerConfig } from "../types.js";
import { AuthState } from "./auth-state.js";

export function shouldPreAuthenticateFromSharedConfig(spiritDataDir: string): boolean {
  return hasResolvableCredentials(spiritDataDir);
}

export async function hasResolvableCredentialsAsync(spiritDataDir: string): Promise<boolean> {
  const extensionReady = await hasResolvableExtensionProviderCredentials(spiritDataDir);
  if (extensionReady !== undefined) {
    return extensionReady;
  }
  return hasResolvableCredentials(spiritDataDir);
}

export async function shouldPreAuthenticateFromSharedConfigAsync(
  spiritDataDir: string,
): Promise<boolean> {
  return hasResolvableCredentialsAsync(spiritDataDir);
}

export function createInitialAuthState(config: AcpServerConfig): AuthState {
  return new AuthState(shouldPreAuthenticateFromSharedConfig(config.spiritDataDir));
}

export async function createInitialAuthStateAsync(config: AcpServerConfig): Promise<AuthState> {
  return new AuthState(await shouldPreAuthenticateFromSharedConfigAsync(config.spiritDataDir));
}

export function canCreateSession(config: AcpServerConfig, authState: AuthState): boolean {
  if (!authState.isAuthenticated()) {
    return false;
  }
  return hasResolvableCredentials(config.spiritDataDir);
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
