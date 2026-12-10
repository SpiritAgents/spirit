import { useLayoutEffect, useMemo, useRef } from "react";

import type { BrowserElementAttachment } from "@spiritagent/ui/composer";
import type { FileSnippetAttachment } from "@spiritagent/ui/composer";
import type { GitCommitAttachment } from "@spiritagent/ui/composer";
import type { MessageQuoteAttachment } from "@spiritagent/ui/composer";
import type { PrDiffAttachment } from "@spiritagent/ui/composer";
import type { TerminalSnippetAttachment } from "@spiritagent/ui/composer";

export type FocusedPaneComposerInsertHandlers = {
  handleBrowserElementPicked: (attachment: BrowserElementAttachment) => void | Promise<void>;
  handlePrDiffAddToThread: (attachment: PrDiffAttachment) => void;
  handleGitCommitAddToThread: (attachment: GitCommitAttachment) => void;
  handleTerminalAddToThread: (attachment: TerminalSnippetAttachment) => void;
  handleFileSnippetAddToThread: (attachment: FileSnippetAttachment) => void;
  handleWorkspaceFileAddToThread: (relativePath: string, sourceTabId?: string) => void;
  handleMessageQuoteAddToThread: (attachment: MessageQuoteAttachment) => void;
};

/**
 * Stable proxies: read focused pane handlers (or latest fallback) via refs at call time so
 * memoized dock subtrees do not re-render when fallback controller closures change.
 */
export function useFocusedPaneComposerInsertCallbacks(
  getFocusedInsert: () => FocusedPaneComposerInsertHandlers | null,
  fallback: FocusedPaneComposerInsertHandlers,
): FocusedPaneComposerInsertHandlers {
  const getFocusedInsertRef = useRef(getFocusedInsert);
  const fallbackRef = useRef(fallback);
  useLayoutEffect(() => {
    getFocusedInsertRef.current = getFocusedInsert;
    fallbackRef.current = fallback;
  });

  return useMemo(
    () => ({
      handleBrowserElementPicked: (attachment) =>
        (
          getFocusedInsertRef.current()?.handleBrowserElementPicked ??
          fallbackRef.current.handleBrowserElementPicked
        )(attachment),
      handlePrDiffAddToThread: (attachment) =>
        (
          getFocusedInsertRef.current()?.handlePrDiffAddToThread ??
          fallbackRef.current.handlePrDiffAddToThread
        )(attachment),
      handleGitCommitAddToThread: (attachment) =>
        (
          getFocusedInsertRef.current()?.handleGitCommitAddToThread ??
          fallbackRef.current.handleGitCommitAddToThread
        )(attachment),
      handleTerminalAddToThread: (attachment) =>
        (
          getFocusedInsertRef.current()?.handleTerminalAddToThread ??
          fallbackRef.current.handleTerminalAddToThread
        )(attachment),
      handleFileSnippetAddToThread: (attachment) =>
        (
          getFocusedInsertRef.current()?.handleFileSnippetAddToThread ??
          fallbackRef.current.handleFileSnippetAddToThread
        )(attachment),
      handleWorkspaceFileAddToThread: (relativePath, sourceTabId) =>
        (
          getFocusedInsertRef.current()?.handleWorkspaceFileAddToThread ??
          fallbackRef.current.handleWorkspaceFileAddToThread
        )(relativePath, sourceTabId),
      handleMessageQuoteAddToThread: (attachment) =>
        (
          getFocusedInsertRef.current()?.handleMessageQuoteAddToThread ??
          fallbackRef.current.handleMessageQuoteAddToThread
        )(attachment),
    }),
    [],
  );
}
