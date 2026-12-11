import type { WorkspaceContentSearchMatch } from "@spiritagent/api/types";

export type SelectedWorkspaceEntry = { kind: "workspace"; relativePath: string };
export type SelectedExternalEntry = { kind: "external"; absolutePath: string };
export type SelectedPlanEntry = { kind: "plan" };
export type SelectedEntry =
  | SelectedWorkspaceEntry
  | SelectedExternalEntry
  | SelectedPlanEntry
  | null;

export type MarkdownViewMode = "preview" | "edit";

export type LoadedDoc =
  | { status: "loading"; readOnly: boolean; title: string; subtitle: string }
  | { status: "ready"; text: string; readOnly: boolean; title: string; subtitle: string }
  | { status: "binary"; readOnly: boolean; title: string; subtitle: string }
  | {
      status: "image";
      readOnly: boolean;
      title: string;
      subtitle: string;
      absolutePath: string;
      mimeType: string;
    }
  | { status: "error"; message: string; readOnly: boolean; title: string; subtitle: string }
  | { status: "empty"; readOnly: boolean; title: string; subtitle: string };

export type SearchHighlightSession = {
  query: string;
  matchesByPath: Map<string, WorkspaceContentSearchMatch[]>;
};
