import type {
  ToolAgentEnabledRule,
  ToolAgentEnabledSkillCatalogEntry,
} from "@spiritagent/agent-core";

export interface HostExtensionContributedSkill {
  id: string;
  extensionId: string;
  extensionName: string;
  scope: "extension";
  name: string;
  description: string;
  path: string;
  content: string;
}

export interface HostExtensionContributedRule {
  id: string;
  extensionId: string;
  extensionName: string;
  scope: "extension";
  title: string;
  path: string;
  content: string;
}

export function overlayExtensionRulesAndSkills<
  T extends {
    skills: readonly HostExtensionContributedSkill[];
    rules: readonly HostExtensionContributedRule[];
  },
>(
  existingRules: readonly ToolAgentEnabledRule[],
  existingSkills: readonly ToolAgentEnabledSkillCatalogEntry[],
  contributions: T,
  log?: (message: string) => void,
): {
  rules: ToolAgentEnabledRule[];
  skills: ToolAgentEnabledSkillCatalogEntry[];
} {
  const claimedSkillNames = new Set(existingSkills.map((skill) => skill.name));
  const overlaySkills: ToolAgentEnabledSkillCatalogEntry[] = [];
  for (const skill of contributions.skills) {
    if (claimedSkillNames.has(skill.name)) {
      log?.(`[extensions] shadowed skill name=${skill.name} kept=existing ignored=${skill.path}`);
      continue;
    }
    claimedSkillNames.add(skill.name);
    overlaySkills.push({
      id: skill.id,
      scope: "extension",
      name: skill.name,
      description: skill.description,
      path: skill.path,
    });
  }

  return {
    rules: [
      ...existingRules,
      ...contributions.rules.map((rule) => ({
        id: rule.id,
        scope: "extension" as const,
        title: rule.title,
        path: rule.path,
        content: rule.content,
      })),
    ],
    skills: [...existingSkills, ...overlaySkills],
  };
}
