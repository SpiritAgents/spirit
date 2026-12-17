import type { ToolBlockSnapshot } from "@spiritagent/api/types";

// i18next falls back to the base verb when a locale omits a phase variant.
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
