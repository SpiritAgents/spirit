import { createContext, useContext, type ReactNode } from "react";

import { ChipShell, type ChipShellProps } from "./chips/chip-shell.js";
import type { QuoteChipOrigin } from "./message-quote-attachment.js";

/** Where a chip click navigates; the host decides resolvability and performs the navigation. */
export type ComposerChipNavigateTarget =
  | { kind: "skill"; alias: string }
  | { kind: "workspaceFile"; path: string; sourceTabId?: string }
  | {
      kind: "fileSnippet";
      filePath: string;
      lineStart: number;
      lineEnd: number;
      sourceTabId?: string;
    }
  | { kind: "sessionReference"; transcriptPath: string }
  | { kind: "thread"; sessionId: string }
  | { kind: "element"; pageUrl: string; sourceTabId?: string }
  | { kind: "gitCommit"; sourceTabId?: string }
  | { kind: "terminalSnippet"; sourceTabId?: string }
  | { kind: "prDiff"; prUrl: string; sourceTabId?: string }
  | {
      kind: "messageQuote";
      quoteSessionId?: string;
      quoteMessageId?: number;
      quoteOrigin?: QuoteChipOrigin;
    };

export type ComposerChipNavigateContextValue = {
  isNavigable: (target: ComposerChipNavigateTarget) => boolean;
  navigate: (target: ComposerChipNavigateTarget) => void;
  /** Current title of a listed thread. */
  threadTitle: (sessionId: string) => string | undefined;
};

/** Default: nothing navigates (previews, tests). The host app provides real resolution. */
export const ComposerChipNavigateContext = createContext<ComposerChipNavigateContextValue>({
  isNavigable: () => false,
  navigate: () => {},
  threadTitle: () => undefined,
});

export function useComposerChipNavigate(): ComposerChipNavigateContextValue {
  return useContext(ComposerChipNavigateContext);
}

export {
  COMPOSER_CHIP_NAVIGATE_POINTER_THRESHOLD_PX,
  pointerMovedBeyondChipNavigateThreshold,
} from "./chips/chip-navigate-threshold.js";

export function NavigableChipShell({
  target,
  children,
  ...shellProps
}: {
  target: ComposerChipNavigateTarget;
  children: ReactNode;
} & Omit<ChipShellProps, "navigable" | "onNavigate" | "children">) {
  const { isNavigable, navigate } = useComposerChipNavigate();
  const navigable = isNavigable(target);
  return (
    <ChipShell
      {...shellProps}
      navigable={navigable}
      onNavigate={navigable ? () => navigate(target) : undefined}
    >
      {children}
    </ChipShell>
  );
}
