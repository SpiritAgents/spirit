import type { ModelCapabilityDefinition } from "./contract.js";

/** Embed a host-issued generated media reference in a tool result. */
export function generatedMediaMarkdown(
  kind: ModelCapabilityDefinition["output"],
  ref: string,
): string {
  return kind === "video" ? `<video src="${ref}" controls></video>` : `![Generated image](${ref})`;
}
