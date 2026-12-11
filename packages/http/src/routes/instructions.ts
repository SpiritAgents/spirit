import {
  SKILL_ROOT_KINDS,
  requireEnum,
  requireObject,
  requireString,
} from "../payload-decoders.js";
import type { StaticApiRoute } from "./router.js";

export const instructionRoutes: readonly StaticApiRoute[] = [
  {
    method: "POST",
    path: "/api/skills",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const name = requireString(obj, "name", { nonEmpty: true });
      const rootKind = requireEnum(obj, "rootKind", SKILL_ROOT_KINDS);
      const summary = requireString(obj, "summary");
      const content = requireString(obj, "content");
      return runHostCommand("createSkill", {
        request: { name, rootKind, summary, content },
      });
    },
  },
  {
    method: "POST",
    path: "/api/skills/remove",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const name = requireString(obj, "name", { nonEmpty: true });
      const rootKind = requireEnum(obj, "rootKind", SKILL_ROOT_KINDS);
      return runHostCommand("deleteSkill", { request: { name, rootKind } });
    },
  },
  {
    method: "POST",
    path: "/api/rules",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const rootKind = requireEnum(obj, "rootKind", SKILL_ROOT_KINDS);
      const description = requireString(obj, "description");
      return runHostCommand("createRule", {
        request: { rootKind, description },
      });
    },
  },
  {
    method: "POST",
    path: "/api/rules/remove",
    handler: ({ body, runHostCommand }) => {
      const obj = requireObject(body);
      const id = requireString(obj, "id", { nonEmpty: true });
      return runHostCommand("deleteRule", { request: { id } });
    },
  },
];
