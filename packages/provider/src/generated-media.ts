import type { ModelCapabilityDefinition } from "./contract.js";

/** Escape the local path for both Markdown destinations and quoted HTML attributes. */
export function generatedMediaMarkdown(
  kind: ModelCapabilityDefinition["output"],
  path: string,
): string {
  const normalized = /^[a-z]:[\\/]/iu.test(path) ? path.replaceAll("\\", "/") : path;
  const src = encodeURIComponent(normalized)
    .replaceAll("%2F", "/")
    .replace(/^([a-z])%3A\//iu, "$1:/")
    .replaceAll("(", "%28")
    .replaceAll(")", "%29");
  return kind === "video" ? `<video src="${src}" controls></video>` : `![Generated image](${src})`;
}
