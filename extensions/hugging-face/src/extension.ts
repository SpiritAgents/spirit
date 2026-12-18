import type { SpiritExtensionContext } from "@spiritagent/extension-sdk";
import { createOAuthMcpExtension, type OAuthMcpExtensionDependencies } from "@spiritagent/oauth";

import { HUGGING_FACE_OAUTH_CONFIG } from "./oauth-config.js";

export type { OAuthAuthorizationState as HuggingFaceAuthorizationState } from "@spiritagent/oauth/ui";
export type HuggingFaceExtensionDependencies = OAuthMcpExtensionDependencies;

export function createHuggingFaceExtension(
  context: SpiritExtensionContext,
  dependencies: HuggingFaceExtensionDependencies = {},
) {
  return createOAuthMcpExtension(HUGGING_FACE_OAUTH_CONFIG, context, dependencies);
}

export function activate(context: SpiritExtensionContext) {
  return createHuggingFaceExtension(context, { startBackgroundRefresh: true });
}
