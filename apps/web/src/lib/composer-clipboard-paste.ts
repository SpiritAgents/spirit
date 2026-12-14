import { normalizeSlashPath } from "@spiritagent/ui/composer";

export type ComposerClipboardPasteAction =
  | { kind: "files"; paths: string[] }
  | { kind: "image" }
  | { kind: "none" };

export type ResolveComposerClipboardPasteOptions = {
  getPathForFile: (file: File) => string | null;
  readClipboardFilePaths?: () => string[];
};

type ClipboardDataLike = {
  files?: ArrayLike<File> | null;
  items?: ArrayLike<{ kind: string; type: string }> | null;
};

/**
 * Resolves a Composer paste event into a single action:
 * 1. Local filesystem file paths (from OS file-list clipboard formats or `clipboardData.files`),
 *    preserving original file paths for both non-image files and copied image files.
 * 2. Raw clipboard bitmap image (e.g. screenshots without a backing file on disk).
 * 3. `"none"` so the Lexical clipboard plugin handles chips or plain text normally.
 */
export function resolveComposerClipboardPasteAction(
  clipboardData: ClipboardDataLike | null | undefined,
  options: ResolveComposerClipboardPasteOptions,
): ComposerClipboardPasteAction {
  const paths: string[] = [];
  const seen = new Set<string>();

  const pushUniquePath = (value: string | null | undefined) => {
    const trimmed = typeof value === "string" ? value.trim() : "";
    if (!trimmed) {
      return;
    }
    const key = normalizeSlashPath(trimmed);
    if (!key || seen.has(key)) {
      return;
    }
    seen.add(key);
    paths.push(trimmed);
  };

  if (options.readClipboardFilePaths) {
    try {
      for (const filePath of options.readClipboardFilePaths()) {
        pushUniquePath(filePath);
      }
    } catch {
      // Ignore native bridge failures and fall back to clipboardData inspection.
    }
  }

  for (const file of Array.from(clipboardData?.files ?? [])) {
    pushUniquePath(options.getPathForFile(file));
  }

  if (paths.length > 0) {
    return { kind: "files", paths };
  }

  const hasClipboardImage = Array.from(clipboardData?.items ?? []).some(
    (item) => item.kind === "file" && item.type.startsWith("image/"),
  );
  if (hasClipboardImage) {
    return { kind: "image" };
  }

  return { kind: "none" };
}
