import { saveToggleState } from "@spiritagent/config/toggle-state";
import { collectEnabledExtensionInstructionContributions } from "@spiritagent/extensions";
import { validateHooksConfig } from "@spiritagent/hooks";
import {
  discoverRuleEntries,
  discoverSkillEntries,
  planMetadataSnapshot,
  resolveInstructionPaths,
} from "@spiritagent/instructions";
import { buildActiveSkillPayload } from "@spiritagent/sessions/host/skills";

import {
  decodeAgentMode,
  decodeBooleanRecord,
  optionalRecord,
  optionalString,
  requireWorkspaceRoot,
} from "./params.js";
import type { HostHandlerContext, HostRpcHandlerMap } from "./types.js";

async function loadCliSkillState(workspaceRoot: string, ctx: HostHandlerContext) {
  const context = { workspaceRoot, spiritDataDir: ctx.spiritDataDir };
  const [discovered, contributions] = await Promise.all([
    discoverSkillEntries(context),
    ctx
      .getExtensionRuntime()
      .manager.list()
      .then((extensions) => collectEnabledExtensionInstructionContributions(extensions)),
  ]);
  const enabledBaseEntries = discovered.filter((entry) => entry.enabled);
  const claimedNames = new Set(enabledBaseEntries.map((entry) => entry.source.name));
  const extensionSkills = contributions.skills.filter((skill) => {
    if (claimedNames.has(skill.name)) {
      return false;
    }
    claimedNames.add(skill.name);
    return true;
  });
  const extensionEntries = extensionSkills.map((skill) => ({
    source: {
      id: skill.id,
      scope: skill.scope,
      name: skill.name,
      description: skill.description,
      path: skill.path,
    },
    content: skill.content,
  }));
  return {
    discovered,
    extensionSkills,
    candidates: [...enabledBaseEntries, ...extensionEntries] as const,
  };
}

async function writeInstructionToggleState(
  kind: "rules" | "skills",
  params: Record<string, unknown>,
  ctx: HostHandlerContext,
): Promise<string> {
  const workspaceRoot = requireWorkspaceRoot(params);
  const paths = resolveInstructionPaths({ workspaceRoot, spiritDataDir: ctx.spiritDataDir });
  const filePath = kind === "rules" ? paths.rulesStateFile : paths.skillsStateFile;
  const enabledOverrides = decodeBooleanRecord(params, "enabledOverrides");
  await saveToggleState(filePath, { enabledOverrides });
  return filePath;
}

export const instructionHandlers: HostRpcHandlerMap = {
  "host.loadCliMetadata": async (params, ctx) => {
    const workspaceRoot = requireWorkspaceRoot(params);
    const context = { workspaceRoot, spiritDataDir: ctx.spiritDataDir };
    const agentMode = decodeAgentMode(params);
    const activePlanPath = optionalString(params, "activePlanPath");
    const skills = await loadCliSkillState(workspaceRoot, ctx);
    return {
      ruleEntries: await discoverRuleEntries(context),
      skillEntries: skills.discovered,
      extensionSkillEntries: skills.extensionSkills.map((skill) => ({
        id: skill.id,
        name: skill.name,
        description: skill.description,
        path: skill.path,
        content: skill.content,
      })),
      planMetadata: planMetadataSnapshot(
        context,
        agentMode,
        activePlanPath ? { activePlanPath } : undefined,
      ),
      hooksSummary: validateHooksConfig({
        spiritDataDir: context.spiritDataDir,
        workspaceRoot: context.workspaceRoot,
      }).summary,
    };
  },

  "host.loadPlanMetadata": (params, ctx) => {
    const workspaceRoot = requireWorkspaceRoot(params);
    const context = { workspaceRoot, spiritDataDir: ctx.spiritDataDir };
    const agentMode = decodeAgentMode(params);
    const activePlanPath = optionalString(params, "activePlanPath");
    return planMetadataSnapshot(
      context,
      agentMode,
      activePlanPath ? { activePlanPath } : undefined,
    );
  },

  "host.writeRuleState": (params, ctx) => writeInstructionToggleState("rules", params, ctx),

  "host.writeSkillState": (params, ctx) => writeInstructionToggleState("skills", params, ctx),

  "host.resolveActiveSkill": async (params, ctx) => {
    const workspaceRoot = requireWorkspaceRoot(params);
    const selector = optionalRecord(params, "skill") ?? {};
    const id = optionalString(selector, "id");
    const skillPath = optionalString(selector, "path");
    const name = optionalString(selector, "name");
    const { candidates } = await loadCliSkillState(workspaceRoot, ctx);
    const entry = candidates.find(
      (candidate) =>
        (id !== undefined && candidate.source.id === id) ||
        (skillPath !== undefined && candidate.source.path === skillPath) ||
        (name !== undefined && candidate.source.name === name),
    );
    if (!entry) {
      throw new Error("Skill not found.");
    }
    return buildActiveSkillPayload(entry);
  },
};
