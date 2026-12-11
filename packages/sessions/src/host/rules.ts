import { existsSync } from "node:fs";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

import { discoverRuleEntries, type InstructionDiscoveryContext } from "@spiritagent/instructions";
import { resolveInstructionPaths } from "@spiritagent/instructions/storage";

import i18n from "@spiritagent/i18n/host";
import type {
  CreateRuleRequest,
  DeleteRuleRequest,
  DesktopSkillRootKind,
} from "@spiritagent/api/types";
import { desktopInstructionPaths, parseSkillRootKind } from "./skills.js";
import { spiritDataDir } from "./storage.js";

export function resolveRuleFilePath(
  instructionPaths: ReturnType<typeof resolveInstructionPaths>,
  rootKind: DesktopSkillRootKind,
): string {
  switch (rootKind) {
    case "workspaceSpirit":
      return instructionPaths.workspaceSpiritRuleFile;
    case "workspaceAgents":
      return instructionPaths.workspaceAgentsRuleFile;
    case "user":
      return instructionPaths.userRuleFile;
    case "userAgents":
      return instructionPaths.userAgentsRuleFile;
    default: {
      const _exhaustive: never = rootKind;
      return _exhaustive;
    }
  }
}

function assertManagedRulePath(
  instructionPaths: ReturnType<typeof resolveInstructionPaths>,
  targetPath: string,
): void {
  const allowed = [
    instructionPaths.workspaceSpiritRuleFile,
    instructionPaths.workspaceAgentsRuleFile,
    instructionPaths.userRuleFile,
    instructionPaths.userAgentsRuleFile,
  ].map((entry) => path.resolve(entry));
  const resolved = path.resolve(targetPath);
  if (!allowed.includes(resolved)) {
    throw new Error(i18n.t("error.rulePathOutsideManaged"));
  }
}

export async function createRuleFile(
  workspaceRoot: string,
  request: CreateRuleRequest,
): Promise<void> {
  const instructionPaths = desktopInstructionPaths(workspaceRoot);
  const rootKind = parseSkillRootKind(request.rootKind);
  const description = request.description.trim();
  if (!description) {
    throw new Error(i18n.t("error.descriptionRequired"));
  }

  const targetPath = resolveRuleFilePath(instructionPaths, rootKind);
  if (existsSync(targetPath)) {
    throw new Error(i18n.t("error.ruleAlreadyExists", { path: targetPath }));
  }

  const fileContent = `# Rules

${description}

${i18n.t("rules.templatePlaceholder")}
`;

  await mkdir(path.dirname(targetPath), { recursive: true });
  await writeFile(targetPath, fileContent, "utf8");
}

export async function deleteRuleFile(
  workspaceRoot: string,
  request: DeleteRuleRequest,
  context: InstructionDiscoveryContext,
): Promise<void> {
  const ruleId = request.id.trim();
  if (!ruleId) {
    throw new Error(i18n.t("error.ruleIdRequired"));
  }

  const entries = await discoverRuleEntries(context);
  const entry = entries.find((item) => item.source.id === ruleId);
  if (!entry) {
    throw new Error(i18n.t("error.ruleNotFound"));
  }
  if (!entry.exists) {
    throw new Error(i18n.t("error.ruleNotFound"));
  }

  const instructionPaths = desktopInstructionPaths(workspaceRoot);
  assertManagedRulePath(instructionPaths, entry.source.path);
  await unlink(entry.source.path);
}

export function buildRuleDiscoveryContext(
  workspaceRoot: string,
  workspaceBinding: "project" | "none" = "project",
): InstructionDiscoveryContext {
  return {
    workspaceRoot,
    spiritDataDir: spiritDataDir(),
    includeWorkspaceScope: workspaceBinding === "project",
  };
}
