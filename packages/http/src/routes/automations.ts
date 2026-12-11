import {
  BadRequestError,
  EFFORT_TOKENS,
  decodeApprovalLevel,
  decodeAutomationTrigger,
  decodeModelRef,
  decodeOptionalModelRef,
  optionalBoolean,
  optionalEnum,
  optionalString,
  requireBoolean,
  requireObject,
  requireString,
} from "../payload-decoders.js";
import type { DynamicApiRoute, StaticApiRoute } from "./router.js";

function parseAutomationRoute(
  pathname: string,
): { automationId: string; action: "item" | "delete" | "enabled" } | { invalid: true } | null {
  const prefix = "/api/automations/";
  if (!pathname.startsWith(prefix)) {
    return null;
  }
  const rest = pathname.slice(prefix.length);
  const segments = rest.split("/");
  if (segments.length === 0 || segments.length > 2) {
    return null;
  }
  const [rawId, subAction] = segments;
  if (!rawId) {
    return null;
  }
  if (subAction !== undefined && subAction !== "delete" && subAction !== "enabled") {
    return null;
  }
  let automationId: string;
  try {
    automationId = decodeURIComponent(rawId);
  } catch {
    return { invalid: true };
  }
  if (!automationId.trim()) {
    return { invalid: true };
  }
  return {
    automationId,
    action: subAction ?? "item",
  };
}

export const automationRoutes: readonly StaticApiRoute[] = [
  {
    method: "GET",
    path: "/api/dreams",
    handler: ({ runHostCommand }) => runHostCommand("listDreamsOverview"),
  },
  {
    method: "GET",
    path: "/api/automations",
    handler: ({ runHostCommand }) => runHostCommand("listAutomations"),
  },
  {
    method: "POST",
    path: "/api/automations",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const title = requireString(obj, "title", { nonEmpty: true });
      const overview = requireString(obj, "overview");
      const trigger = decodeAutomationTrigger(obj.trigger, "trigger");
      const workspaceRoot = requireString(obj, "workspaceRoot");
      const modelRef = decodeModelRef(obj.modelRef, "modelRef");
      const effort = optionalEnum(obj, "effort", EFFORT_TOKENS);
      const approvalLevel = decodeApprovalLevel(obj.approvalLevel, "approvalLevel");
      const enabled = optionalBoolean(obj, "enabled");
      return runHostCommand("createAutomation", {
        request: {
          title,
          overview,
          trigger,
          workspaceRoot,
          modelRef,
          ...(effort !== undefined ? { effort } : {}),
          approvalLevel,
          ...(enabled !== undefined ? { enabled } : {}),
        },
      });
    },
  },
];

export const automationDynamicRoute: DynamicApiRoute = {
  match(pathname, method) {
    const parsed = parseAutomationRoute(pathname);
    if (!parsed) {
      return undefined;
    }
    if ("invalid" in parsed) {
      return {
        status: "matched",
        handler: () => {
          throw new BadRequestError("Invalid automation ID.");
        },
      };
    }

    const { automationId, action } = parsed;
    if (action === "item") {
      if (method === "GET") {
        return {
          status: "matched",
          handler: async ({ runHostCommand }) => {
            const detail = await runHostCommand("getAutomation", { automationId });
            return detail ?? null;
          },
        };
      }
      if (method === "POST") {
        return {
          status: "matched",
          handler: ({ body, runHostCommand }) => {
            const obj = requireObject(body);
            const title = optionalString(obj, "title", { nonEmpty: true });
            const overview = optionalString(obj, "overview");
            const trigger =
              obj.trigger !== undefined
                ? decodeAutomationTrigger(obj.trigger, "trigger")
                : undefined;
            const workspaceRoot = optionalString(obj, "workspaceRoot");
            const modelRef = decodeOptionalModelRef(obj, "modelRef");
            const effort = optionalEnum(obj, "effort", EFFORT_TOKENS);
            const approvalLevel =
              obj.approvalLevel !== undefined
                ? decodeApprovalLevel(obj.approvalLevel, "approvalLevel")
                : undefined;
            const enabled = optionalBoolean(obj, "enabled");
            return runHostCommand("updateAutomation", {
              automationId,
              patch: {
                ...(title !== undefined ? { title } : {}),
                ...(overview !== undefined ? { overview } : {}),
                ...(trigger !== undefined ? { trigger } : {}),
                ...(workspaceRoot !== undefined ? { workspaceRoot } : {}),
                ...(modelRef !== undefined ? { modelRef } : {}),
                ...(effort !== undefined ? { effort } : {}),
                ...(approvalLevel !== undefined ? { approvalLevel } : {}),
                ...(enabled !== undefined ? { enabled } : {}),
              },
            });
          },
        };
      }
      return { status: "method-not-allowed", allowedMethods: ["GET", "POST"] };
    }

    if (action === "delete") {
      if (method !== "POST") {
        return { status: "method-not-allowed", allowedMethods: ["POST"] };
      }
      return {
        status: "matched",
        handler: ({ runHostCommand }) => runHostCommand("deleteAutomation", { automationId }),
      };
    }

    if (method !== "POST") {
      return { status: "method-not-allowed", allowedMethods: ["POST"] };
    }
    return {
      status: "matched",
      handler: ({ body, runHostCommand }) => {
        const obj = requireObject(body);
        const enabled = requireBoolean(obj, "enabled");
        return runHostCommand("setAutomationEnabled", { automationId, enabled });
      },
    };
  },
};
