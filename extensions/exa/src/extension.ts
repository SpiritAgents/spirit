import type { SpiritExtensionContext } from "@spiritagent/extension-toolkit/desktop-ui";
import {
  createOAuthMcpExtension,
  type OAuthMcpExtensionDependencies,
} from "@spiritagent/extension-toolkit/oauth-mcp";

import { EXA_OAUTH_CONFIG } from "./oauth-config.js";

export type { OAuthAuthorizationState as ExaAuthorizationState } from "@spiritagent/extension-toolkit/desktop-ui";
export type ExaExtensionDependencies = OAuthMcpExtensionDependencies;

export function createExaExtension(
  context: SpiritExtensionContext,
  dependencies: ExaExtensionDependencies = {},
) {
  return createOAuthMcpExtension(EXA_OAUTH_CONFIG, context, dependencies);
}

export function activate(context: SpiritExtensionContext) {
  return createExaExtension(context, { startBackgroundRefresh: true });
}
