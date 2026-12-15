import { saveToggleState } from "@spiritagent/config/toggle-state";
import { collectEnabledExtensionInstructionContributions } from "@spiritagent/extensions";
import { validateHooksConfig } from "@spiritagent/hooks";
import {
  discoverSkillEntries,
  loadHostInstructionMetadata,
  planMetadataSnapshot,
  resolveInstructionPaths,
  type HostSkillEntry,
} from "@spiritagent/instructions";
import { buildActiveSkillPayload } from "@spiritagent/sessions/host/skills";

import {
  decodeAgentMode,
  decodeBooleanRecord,
  optionalEnum,
  optionalRecord,
  optionalString,
  requireWorkspaceRoot,
} from "./params.js";
import type { HostHandlerContext, HostRpcHandlerMap } from "./types.js";

const WORKSPACE_BINDINGS = ["project", "none"] as const;

function filterUnclaimedExtensionSkills<T extends { name: string }>(
  discovered: readonly HostSkillEntry[],
  extensionSkills: readonly T[],
): T[] {
  const enabledBaseEntries = discovered.filter((entry) => entry.enabled);
  const claimedNames = new Set(enabledBaseEntries.map((entry) => entry.source.name));
  return extensionSkills.filter((skill) => {
    if (claimedNames.has(skill.name)) {
      return false;
    }
    claimedNames.add(skill.name);
    return true;
  });
}

async function loadCliSkillState(
  workspaceRoot: string,
  ctx: HostHandlerContext,
  includeWorkspaceScope = true,
) {
  const context = { workspaceRoot, spiritDataDir: ctx.spiritDataDir, includeWorkspaceScope };
  const [discovered, contributions] = await Promise.all([
    discoverSkillEntries(context),
    ctx
      .getExtensionRuntime()
      .manager.list()
      .then((extensions) => collectEnabledExtensionInstructionContributions(extensions)),
  ]);
  const enabledBaseEntries = discovered.filter((entry) => entry.enabled);
  const extensionSkills = filterUnclaimedExtensionSkills(discovered, contributions.skills);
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
    const workspaceBinding = optionalEnum(params, "workspaceBinding", WORKSPACE_BINDINGS);
    const includeWorkspaceScope = workspaceBinding !== "none";
    const context = { workspaceRoot, spiritDataDir: ctx.spiritDataDir, includeWorkspaceScope };
    const agentMode = decodeAgentMode(params);
    const activePlanPath = optionalString(params, "activePlanPath");
    const [metadata, contributions] = await Promise.all([
      loadHostInstructionMetadata(context, {
        agentMode,
        ...(activePlanPath ? { activePlanPath } : {}),
      }),
      ctx
        .getExtensionRuntime()
        .manager.list()
        .then((extensions) => collectEnabledExtensionInstructionContributions(extensions)),
    ]);
    const extensionSkills = filterUnclaimedExtensionSkills(
      metadata.skills.entries,
      contributions.skills,
    );
    return {
      ruleEntries: [...metadata.rules.entries],
      skillEntries: [...metadata.skills.entries],
      extensionSkillEntries: extensionSkills.map((skill) => ({
        id: skill.id,
        name: skill.name,
        description: skill.description,
        path: skill.path,
        content: skill.content,
      })),
      planMetadata: metadata.planMetadata,
      hooksSummary: validateHooksConfig({
        spiritDataDir: context.spiritDataDir,
        workspaceRoot: includeWorkspaceScope ? context.workspaceRoot : undefined,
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
    const workspaceBinding = optionalEnum(params, "workspaceBinding", WORKSPACE_BINDINGS);
    const includeWorkspaceScope = workspaceBinding !== "none";
    const selector = optionalRecord(params, "skill") ?? {};
    const id = optionalString(selector, "id");
    const skillPath = optionalString(selector, "path");
    const name = optionalString(selector, "name");
    const { candidates } = await loadCliSkillState(workspaceRoot, ctx, includeWorkspaceScope);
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
