import type { SpiritExtensionContext } from "@spiritagent/extension-toolkit/desktop-ui";
import {
  createOAuthMcpExtension,
  type OAuthMcpExtensionDependencies,
} from "@spiritagent/extension-toolkit/oauth-mcp";

import { NOTION_OAUTH_CONFIG } from "./oauth-config.js";

export type { OAuthAuthorizationState as NotionAuthorizationState } from "@spiritagent/extension-toolkit/desktop-ui";
export type NotionExtensionDependencies = OAuthMcpExtensionDependencies;

export function createNotionExtension(
  context: SpiritExtensionContext,
  dependencies: NotionExtensionDependencies = {},
) {
  return createOAuthMcpExtension(NOTION_OAUTH_CONFIG, context, dependencies);
}

export function activate(context: SpiritExtensionContext) {
  return createNotionExtension(context, { startBackgroundRefresh: true });
}
