import type { ToolBlockSnapshot } from "@spiritagent/api/types";

function requestedAspectRatio(excerpt: string | undefined): number | undefined {
  if (!excerpt) return undefined;
  try {
    const target: unknown = JSON.parse(excerpt);
    if (!target || typeof target !== "object" || !("arguments" in target)) return undefined;
    const args = target.arguments;
    if (!args || typeof args !== "object") return undefined;
    for (const value of [
      "size" in args && args.size,
      "aspect_ratio" in args && args.aspect_ratio,
    ]) {
      const match = typeof value === "string" && /^([1-9]\d{0,4})[x:]([1-9]\d{0,4})$/u.exec(value);
      if (match) {
        // Use a bounded frame even if the request contains extreme dimensions.
        return Math.max(0.5, Math.min(3, Number(match[1]) / Number(match[2])));
      }
    }
  } catch {
    // An in-flight tool call may still have a partial JSON excerpt.
  }
  return undefined;
}

export function generatedMediaLayout(tool: ToolBlockSnapshot) {
  const image = tool.artifact === "image";
  const paths = image ? tool.imagePaths : tool.videoPaths;
  const assets = [...new Set(paths?.map((path) => path.trim()).filter(Boolean))];
  if (tool.phase !== "failed" && !assets.length) assets.push("");
  const aspectRatio = requestedAspectRatio(tool.argsExcerpt) ?? (image ? 1 : 16 / 9);
  return { assets, aspectRatio };
}
