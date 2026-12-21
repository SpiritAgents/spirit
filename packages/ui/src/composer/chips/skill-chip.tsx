import { NavigableChipShell } from "../chip-navigate-context.js";
import { SKILL_CHIP_CLASS, SKILL_MESSAGE_CHIP_CLASS } from "../skill-chip-styles.js";
import { COMPACT_SLASH_ALIAS, formatSkillTitle } from "../skill-slash.js";
import { SLASH_ACTION_ICONS } from "../slash-action-icons.js";
import { WORKSPACE_FILE_ICON_CHIP_CLASS } from "../workspace-file-icon-sizes.js";
import { ChipIcon, ChipLabel } from "./chip-shell.js";

type SkillChipProps = {
  alias: string;
  variant?: "composer" | "message";
};

export function SkillChip({ alias, variant = "composer" }: SkillChipProps) {
  const title = formatSkillTitle(alias);
  const inComposer = variant === "composer";
  const Icon = SLASH_ACTION_ICONS[alias === COMPACT_SLASH_ALIAS ? "compact" : "skill"];
  const icon = <Icon className={WORKSPACE_FILE_ICON_CHIP_CLASS} aria-hidden strokeWidth={1.75} />;
  return (
    <NavigableChipShell
      target={{ kind: "skill", alias }}
      data-chip-kind="skill"
      className={inComposer ? SKILL_CHIP_CLASS : SKILL_MESSAGE_CHIP_CLASS}
      aria-label={title}
      title={inComposer ? undefined : title}
      trailingSpacer={inComposer}
    >
      {inComposer ? <ChipIcon>{icon}</ChipIcon> : icon}
      <ChipLabel dir="ltr">{title}</ChipLabel>
    </NavigableChipShell>
  );
}
