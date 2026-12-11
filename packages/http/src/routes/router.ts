import type { IncomingMessage, ServerResponse } from "node:http";

import type { CommandPayloads } from "@spiritagent/api/command-payloads";
import type { HostCommandName } from "@spiritagent/api/commands";

import type { ExtensionUiGrantRegistry } from "../extension-ui-grants.js";

export type HttpMethod = "GET" | "POST";

export type HostCommandArgs<K extends HostCommandName> = CommandPayloads[K] extends undefined
  ? []
  : undefined extends CommandPayloads[K]
    ? [payload?: CommandPayloads[K]]
    : [payload: CommandPayloads[K]];

export type RunHostCommand = <K extends HostCommandName>(
  command: K,
  ...args: HostCommandArgs<K>
) => Promise<unknown>;

export interface ApiRouteContext {
  request: IncomingMessage;
  response: ServerResponse;
  pathname: string;
  searchParams: URLSearchParams;
  body: unknown;
  deviceId: string;
  runHostCommand: RunHostCommand;
  grantRegistry: ExtensionUiGrantRegistry;
}

export type ApiRouteHandler = (ctx: ApiRouteContext) => Promise<unknown> | unknown;

export interface StaticApiRoute {
  method: HttpMethod;
  path: string;
  handler: ApiRouteHandler;
}

export type DynamicRouteMatch =
  | {
      status: "matched";
      handler: ApiRouteHandler;
    }
  | {
      status: "method-not-allowed";
      allowedMethods: readonly HttpMethod[];
    };

export interface DynamicApiRoute {
  match(pathname: string, method: string): DynamicRouteMatch | undefined;
}

export type ApiRouteDispatchMatch =
  | {
      status: "matched";
      handler: ApiRouteHandler;
    }
  | {
      status: "method-not-allowed";
      allowedMethods: readonly HttpMethod[];
    }
  | {
      status: "not-found";
    };

export interface ApiRouter {
  match(pathname: string, method: string): ApiRouteDispatchMatch;
}

export function createApiRouter(options: {
  staticRoutes: readonly StaticApiRoute[];
  dynamicRoutes?: readonly DynamicApiRoute[];
}): ApiRouter {
  const byPath = new Map<string, Map<HttpMethod, ApiRouteHandler>>();

  for (const route of options.staticRoutes) {
    let methods = byPath.get(route.path);
    if (!methods) {
      methods = new Map();
      byPath.set(route.path, methods);
    }
    if (methods.has(route.method)) {
      throw new Error(`Duplicate API route registration: ${route.method} ${route.path}`);
    }
    methods.set(route.method, route.handler);
  }

  const dynamicRoutes = options.dynamicRoutes ?? [];

  return {
    match(pathname: string, method: string): ApiRouteDispatchMatch {
      const normalizedMethod = method.toUpperCase();
      const methods = byPath.get(pathname);
      if (methods) {
        const handler = methods.get(normalizedMethod as HttpMethod);
        if (handler) {
          return { status: "matched", handler };
        }
        return {
          status: "method-not-allowed",
          allowedMethods: [...methods.keys()],
        };
      }

      for (const dynamicRoute of dynamicRoutes) {
        const matched = dynamicRoute.match(pathname, normalizedMethod);
        if (matched) {
          return matched;
        }
      }

      return { status: "not-found" };
    },
  };
}
