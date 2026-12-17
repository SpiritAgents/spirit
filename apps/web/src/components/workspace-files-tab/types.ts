import type { WorkspaceContentSearchMatch } from "@spiritagent/api/types";

export type SelectedWorkspaceEntry = { kind: "workspace"; relativePath: string };
export type SelectedExternalEntry = { kind: "external"; absolutePath: string };
export type SelectedEntry = SelectedWorkspaceEntry | SelectedExternalEntry | null;

export type MarkdownViewMode = "preview" | "edit";

export type LoadedDoc =
  | { status: "loading"; title: string; subtitle: string }
  | { status: "ready"; text: string; title: string; subtitle: string }
  | { status: "binary"; title: string; subtitle: string }
  | {
      status: "image";
      title: string;
      subtitle: string;
      absolutePath: string;
      mimeType: string;
    }
  | { status: "error"; message: string; title: string; subtitle: string };

export type SearchHighlightSession = {
  query: string;
  matchesByPath: Map<string, WorkspaceContentSearchMatch[]>;
};
