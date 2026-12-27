import { isMarkdownPath, looksLikeAbsolutePath } from "@spiritagent/ui/rendering/file-picker-path";
import {
  localMarkdownFileHref,
  isMarkdownLocalPathUrl,
} from "@spiritagent/ui/rendering/markdown-local-url";
import { resolveMarkdownLocalImageFilePath } from "@spiritagent/ui/rendering/markdown-local-image-src";
import { tryResolveWorkspaceRelativePath } from "@/lib/read-file-tool-navigation";
import type {
  EditorFileRevealLocation,
  WorkspaceEditorViewMode,
} from "@/lib/workspace-editor-navigation";

export type MarkdownWorkspaceLinkKind = "file" | "directory";

export type MarkdownWorkspaceLinkTarget = {
  absolutePath: string;
  relativePath: string;
  trailingSlash: boolean;
  reveal?: EditorFileRevealLocation;
};

export type MarkdownWorkspaceLinkHandlers = {
  openWorkspaceFileInNewTab: (
    relativePath: string,
    options?: { viewMode?: WorkspaceEditorViewMode; reveal?: EditorFileRevealLocation },
  ) => void;
  revealWorkspaceDirectory: (relativePath: string) => void;
  statHostTextFile?: (absolutePath: string) => Promise<{ exists: boolean; isFile: boolean }>;
};

function lineSelection(fragment: string | undefined): EditorFileRevealLocation | undefined {
  const match = fragment && /^L([1-9]\d*)(?:-L?([1-9]\d*))?$/iu.exec(fragment);
  if (!match) return undefined;
  const line = Number(match[1]);
  const endLine = Number(match[2] ?? match[1]);
  return Number.isSafeInteger(endLine) && line <= endLine ? { line, endLine } : undefined;
}

function decodeLocalPath(path: string): string | null {
  if (/%(?:2f|5c)/iu.test(path)) return null;
  try {
    const decoded = decodeURIComponent(path).replace(/^\/(?=[a-z]:\/)/iu, "");
    if (!isMarkdownLocalPathUrl(decoded) || /^\s*[\\/]{2}|\p{Cc}/u.test(decoded)) return null;
    // Relative links are normalized against the document's directory below.
    if (!looksLikeAbsolutePath(decoded)) return decoded;
    const [root, ...segments] = decoded.trim().split(/[\\/]/u);
    if (segments.includes("..")) return null;
    const pathSegments = segments.filter((segment) => segment && segment !== ".");
    const suffix = pathSegments.length && /[\\/]$/u.test(decoded) ? "/" : "";
    return `${root}/${pathSegments.join("/")}${suffix}`;
  } catch {
    return null;
  }
}

export function resolveMarkdownWorkspaceLink(
  href: string,
  options: { baseDir: string; workspaceRoot: string },
): MarkdownWorkspaceLinkTarget | null {
  const local = localMarkdownFileHref(href) ?? href.trim();
  if (!isMarkdownLocalPathUrl(local)) return null;
  const [pathAndQuery, ...fragments] = local.split("#");
  const pathPart = decodeLocalPath(pathAndQuery?.split("?")[0] ?? "");
  if (!pathPart) return null;
  const reveal = fragments.length === 1 ? lineSelection(fragments[0]) : undefined;
  const trailingSlash = pathPart.endsWith("/");
  const absolutePath = resolveMarkdownLocalImageFilePath(
    pathPart,
    options.baseDir,
    options.workspaceRoot,
  );
  if (!absolutePath) {
    return null;
  }
  const relative = tryResolveWorkspaceRelativePath(options.workspaceRoot, absolutePath);
  if (relative === null) {
    return null;
  }
  return {
    absolutePath,
    relativePath: relative === "." ? "" : relative,
    trailingSlash,
    ...(reveal ? { reveal } : {}),
  };
}

export function inferMarkdownWorkspaceLinkKind(
  target: Pick<MarkdownWorkspaceLinkTarget, "relativePath" | "trailingSlash">,
  stat?: { exists: boolean; isFile: boolean },
): MarkdownWorkspaceLinkKind {
  if (stat?.exists) {
    return stat.isFile ? "file" : "directory";
  }
  if (target.trailingSlash || target.relativePath === "") {
    return "directory";
  }
  const basename = target.relativePath.split("/").pop() ?? "";
  return basename.includes(".") ? "file" : "directory";
}

async function navigateMarkdownWorkspaceLink(
  target: MarkdownWorkspaceLinkTarget,
  handlers: MarkdownWorkspaceLinkHandlers,
): Promise<void> {
  let stat: { exists: boolean; isFile: boolean } | undefined;
  if (handlers.statHostTextFile) {
    try {
      stat = await handlers.statHostTextFile(target.absolutePath);
    } catch {
      stat = undefined;
    }
  }
  const kind = inferMarkdownWorkspaceLinkKind(target, stat);
  if (kind === "directory") {
    handlers.revealWorkspaceDirectory(target.relativePath);
    return;
  }
  handlers.openWorkspaceFileInNewTab(target.relativePath, {
    viewMode: !target.reveal && isMarkdownPath(target.relativePath) ? "preview" : "edit",
    ...(target.reveal ? { reveal: target.reveal } : {}),
  });
}

/** Returns true when href is a workspace-local path; navigation may finish asynchronously. */
export function tryHandleMarkdownWorkspaceLink(
  href: string,
  handlers: MarkdownWorkspaceLinkHandlers,
  options: { baseDir: string; workspaceRoot: string },
): boolean {
  const target = resolveMarkdownWorkspaceLink(href, options);
  if (!target) {
    return false;
  }
  void navigateMarkdownWorkspaceLink(target, handlers);
  return true;
}
