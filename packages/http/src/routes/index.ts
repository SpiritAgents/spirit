import { configRoutes } from "./config.js";
import { conversationRoutes } from "./conversation.js";
import { extensionUiRoutes } from "./extension-ui.js";
import { extensionRoutes } from "./extensions.js";
import { gitRoutes } from "./git.js";
import { instructionRoutes } from "./instructions.js";
import { mcpRoutes } from "./mcp.js";
import { providerRoutes } from "./providers.js";
import { createApiRouter, type ApiRouter } from "./router.js";
import { sessionRoutes } from "./sessions.js";
import { workspaceRoutes } from "./workspace.js";

export type {
  ApiRouteContext,
  ApiRouteDispatchMatch,
  ApiRouteHandler,
  ApiRouter,
  HostCommandArgs,
  HttpMethod,
  RunHostCommand,
  StaticApiRoute,
} from "./router.js";
export { createApiRouter } from "./router.js";

export function createDefaultApiRouter(): ApiRouter {
  return createApiRouter({
    staticRoutes: [
      ...configRoutes,
      ...providerRoutes,
      ...mcpRoutes,
      ...extensionRoutes,
      ...extensionUiRoutes,
      ...instructionRoutes,
      ...gitRoutes,
      ...conversationRoutes,
      ...sessionRoutes,
      ...workspaceRoutes,
    ],
  });
}
