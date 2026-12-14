import type { Messages } from "@/i18n/messages";

export function promptForWorkspace(workspaceRoot: string): string {
  const trimmed = workspaceRoot.trim();
  const normalized = trimmed.replace(/\\/gu, "/").replace(/\/+$/u, "");
  const segments = normalized.split("/").filter((segment) => segment.length > 0);
  const label = segments.at(-1);
  if (!label || /^[a-z]:$/iu.test(label)) {
    return `${trimmed || "~"} $ `;
  }
  return `~/${label} $ `;
}

export function mockCommandOutput(
  command: string,
  workspaceRoot: string,
  copy: Messages["desktop"]["shell"],
): string[] {
  const normalized = command.trim().toLowerCase();
  if (!normalized) {
    return [];
  }

  if (normalized === "help") {
    return [
      copy.helpTitle,
      copy.helpDir,
      copy.helpTree,
      copy.helpGitStatus,
      copy.helpBuild,
      copy.helpClear,
      "",
      copy.currentWorkspace(workspaceRoot),
    ];
  }

  if (normalized === "dir" || normalized === "ls") {
    return [
      `Directory: ${workspaceRoot}`,
      "",
      "Mode                LastWriteTime         Name",
      "d----        2026/04/07     09:00         public",
      "d----        2026/04/07     09:00         src",
      "d----        2026/04/07     09:00         SPIRIT",
      "-a---        2026/04/07     09:00         package.json",
      "-a---        2026/04/07     09:00         vite.config.ts",
    ];
  }

  if (normalized === "tree") {
    return [
      ".\\",
      "|-- public",
      "|   `-- favicon.svg",
      "|-- src",
      "|   |-- App.tsx",
      "|   |-- index.css",
      "|   `-- components",
      "|       |-- hero.tsx",
      "|       `-- spirit-desktop-window.tsx",
      "`-- SPIRIT",
    ];
  }

  if (normalized === "git status") {
    return [
      "On branch main",
      "Your branch is up to date with 'origin/main'.",
      "",
      "Changes not staged for commit:",
      "  modified: src/components/hero.tsx",
      "  modified: src/index.css",
      "  modified: package.json",
      "",
      "no changes added to commit",
    ];
  }

  if (normalized === "npm run build" || normalized === "npm build") {
    return [
      `> spiritagent.app@0.0.0 build ${workspaceRoot}`,
      "> vite build",
      "",
      "vite v8 building for production...",
      "transforming modules...",
      "rendering chunks...",
      "dist/index.html                 0.62 kB",
      "dist/assets/index-preview.js  411.20 kB",
      "built in 2.31s",
    ];
  }

  if (normalized === "clear" || normalized === "cls") {
    return ["__CLEAR__"];
  }

  return [copy.unsupportedCommand(command.trim()), copy.typeHelp];
}
