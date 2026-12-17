import type { ToolBlockSnapshot } from "@spiritagent/api/types";

/** Locales can supply tense-specific keys such as tool.edit_running. i18next falls back to the base verb. */
export function phaseToVerbContext(phase: ToolBlockSnapshot["phase"]): string | undefined {
  switch (phase) {
    case "preview":
    case "running":
    case "pending-approval":
      return "running";
    case "succeeded":
      return "succeeded";
    case "failed":
    default:
      return undefined;
  }
}
