import { NavigableChipShell } from "../chip-navigate-context.js";
import { SKILL_CHIP_CLASS } from "../skill-chip-styles.js";
import { formatSkillTitle } from "../skill-slash.js";
import { ChipLabel, ChipLeadingSpacer } from "./chip-shell.js";

type SkillChipProps = {
  alias: string;
  variant?: "composer" | "message";
};

export function SkillChip({ alias, variant = "composer" }: SkillChipProps) {
  const title = formatSkillTitle(alias);
  const inComposer = variant === "composer";
  return (
    <NavigableChipShell
      target={{ kind: "skill", alias }}
      data-chip-kind="skill"
      className={SKILL_CHIP_CLASS}
      aria-label={title}
      title={inComposer ? undefined : title}
      trailingSpacer={inComposer}
    >
      {inComposer && <ChipLeadingSpacer />}
      <ChipLabel dir="ltr">{title}</ChipLabel>
    </NavigableChipShell>
  );
}
