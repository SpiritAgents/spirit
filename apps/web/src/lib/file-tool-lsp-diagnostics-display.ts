import type { LspWriteDiagnosticsUi } from "@spiritagent/agent-core";

import { DESKTOP_ITEM_HIGHLIGHT } from "@/lib/desktop-chrome";
import type { ToolBlockSnapshot } from "@spiritagent/api/types";

export const toolCardFileNameDetailClass = "text-muted-foreground/42 dark:text-muted-foreground/45";

export const toolCardFailedStatusClass = "text-muted-foreground/30 dark:text-muted-foreground/32";

export const clickableToolCardTriggerClass = DESKTOP_ITEM_HIGHLIGHT;

export function lspDiagnosticsCounts(diagnostics: LspWriteDiagnosticsUi): {
  errorCount: number;
  warningCount: number;
} {
  let errorCount = 0;
  let warningCount = 0;
  for (const item of diagnostics.items) {
    if (item.severity === "error") {
      errorCount += 1;
    } else if (item.severity === "warning") {
      warningCount += 1;
    }
  }
  return { errorCount, warningCount };
}

export function shouldShowLspDiagnosticsOnToolCard(
  tool: Pick<ToolBlockSnapshot, "phase" | "lspWriteDiagnostics">,
): tool is ToolBlockSnapshot & { lspWriteDiagnostics: LspWriteDiagnosticsUi } {
  if (tool.phase !== "succeeded" || !tool.lspWriteDiagnostics) {
    return false;
  }
  const { errorCount, warningCount } = lspDiagnosticsCounts(tool.lspWriteDiagnostics);
  return errorCount > 0 || warningCount > 0;
}
