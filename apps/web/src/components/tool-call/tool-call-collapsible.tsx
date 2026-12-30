import { MinimalToolCallCard } from "@/components/minimal-tool-call-card";
import { McpAppToolCard } from "@/components/mcp-app/mcp-app-tool-card";
import { ExecuteToolGroup } from "@/components/tool-call/execute-tool-group";
import { GeneratedMediaToolCard } from "@/components/tool-call/generated-media-tool-card";
import type {
  ReadLocalImagePreview,
  ReadLocalVideoPreview,
  ReadManagedVideoPreview,
  SaveLocalImageAs,
} from "@/components/tool-call/tool-call-types";
import { isBackgroundExecuteGroupTool } from "@spiritagent/sessions/lib/execute-tool-group";
import type { EditorFileTarget } from "@/lib/workspace-editor-navigation";
import type { ToolBlockSnapshot } from "@spiritagent/api/types";

export function ToolCallCollapsible({
  tool,
  workspaceRoot = "",
  readLocalImagePreviewDataUrl,
  readLocalVideoPreviewUrl,
  readManagedVideoPreviewUrl,
  saveLocalImageAs,
  onOpenSubagentViewer,
  onOpenReadFile,
  onAbortShell,
}: {
  tool: ToolBlockSnapshot;
  workspaceRoot?: string;
  readLocalImagePreviewDataUrl: ReadLocalImagePreview;
  readLocalVideoPreviewUrl: ReadLocalVideoPreview;
  readManagedVideoPreviewUrl: ReadManagedVideoPreview;
  saveLocalImageAs: SaveLocalImageAs;
  onOpenSubagentViewer?: (toolCallId: string) => void;
  onOpenReadFile?: (target: EditorFileTarget) => void;
  onAbortShell?: (toolCallId: string) => void;
}) {
  if (tool.artifact) {
    return (
      <GeneratedMediaToolCard
        tool={tool}
        readLocalImagePreviewDataUrl={readLocalImagePreviewDataUrl}
        readLocalVideoPreviewUrl={readLocalVideoPreviewUrl}
        readManagedVideoPreviewUrl={readManagedVideoPreviewUrl}
        saveLocalImageAs={saveLocalImageAs}
      />
    );
  }

  if (tool.mcpApp) {
    return <McpAppToolCard tool={tool} />;
  }

  if (isBackgroundExecuteGroupTool(tool)) {
    return (
      <ExecuteToolGroup
        tool={tool}
        renderChildTool={(child) => (
          <ToolCallCollapsible
            tool={child}
            workspaceRoot={workspaceRoot}
            readLocalImagePreviewDataUrl={readLocalImagePreviewDataUrl}
            readLocalVideoPreviewUrl={readLocalVideoPreviewUrl}
            readManagedVideoPreviewUrl={readManagedVideoPreviewUrl}
            saveLocalImageAs={saveLocalImageAs}
            onOpenSubagentViewer={onOpenSubagentViewer}
            onOpenReadFile={onOpenReadFile}
            onAbortShell={onAbortShell}
          />
        )}
      />
    );
  }

  return (
    <MinimalToolCallCard
      tool={tool}
      workspaceRoot={workspaceRoot}
      onOpenSubagentViewer={onOpenSubagentViewer}
      onOpenReadFile={onOpenReadFile}
      onAbortShell={onAbortShell}
    />
  );
}
