import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import "@xterm/xterm/css/xterm.css";

import { Terminal as TerminalIcon } from "lucide-react";

import { getElectronShellBridge } from "@/adapters/electron";

import { Button } from "@spiritagent/ui/button";
import { EmptyCard } from "@spiritagent/ui/empty";
import { WorkspaceTerminalContextMenu } from "@/components/workspace-terminal-context-menu";
import { TerminalSelectionMenu } from "@/components/workspace-terminal-selection-menu";
import { createWorkspaceTerminalSession } from "@/lib/workspace-xterm";
import { desktopTranslucencyTerminalTintClass } from "@/lib/desktop-translucency-surface";
import { cn } from "@spiritagent/ui/cn";
import type { Terminal } from "@xterm/xterm";

export type WorkspaceTerminalTabProps = {
  workspaceRoot: string;
  /** Notifies the parent when the terminal title changes (from OSC 0/2 sequences); undefined when there is no title */
  onTitleChange?: (title: string | undefined) => void;
  /** Terminal name used for the Chip and menu display (OSC title or the default Terminal label). */
  terminalDisplayName?: string;
  onTerminalAddToThread?: (
    attachment: import("@spiritagent/ui/composer").TerminalSnippetAttachment,
  ) => void;
  /** True while the sidebar is being continuously drag-resized; pauses terminal fit until release. */
  suspendTerminalResize?: boolean;
  /** Windows Mica / macOS Vibrancy: the terminal keeps higher opacity to ensure ANSI readability. */
  useTranslucency?: boolean;
};

export function WorkspaceTerminalTab({
  workspaceRoot,
  onTitleChange,
  terminalDisplayName = "Terminal",
  onTerminalAddToThread,
  suspendTerminalResize = false,
  useTranslucency = false,
}: WorkspaceTerminalTabProps) {
  const { t } = useTranslation();
  const containerRef = useRef<HTMLDivElement>(null);
  const sessionScheduleFitRef = useRef<(() => void) | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const shell = getElectronShellBridge();
  const canEmbed = Boolean(shell);
  const trimmed = workspaceRoot.trim();
  const terminalSessionKey = `${trimmed}\u0000${canEmbed}\u0000${retryNonce}`;
  const [terminalResult, setTerminalResult] = useState<{
    key: string;
    terminal: Terminal | null;
  }>({ key: terminalSessionKey, terminal: null });
  const [embedErrorResult, setEmbedErrorResult] = useState<{
    key: string;
    message: string | null;
  }>({ key: terminalSessionKey, message: null });
  const terminal = terminalResult.key === terminalSessionKey ? terminalResult.terminal : null;
  const embedError = embedErrorResult.key === terminalSessionKey ? embedErrorResult.message : null;
  const onTitleChangeRef = useRef(onTitleChange);
  const tRef = useRef(t);
  const suspendResizeRef = useRef(suspendTerminalResize);
  useLayoutEffect(() => {
    onTitleChangeRef.current = onTitleChange;
  });
  useLayoutEffect(() => {
    tRef.current = t;
  });
  useLayoutEffect(() => {
    suspendResizeRef.current = suspendTerminalResize;
  });

  useEffect(() => {
    const shellBridge = getElectronShellBridge();
    if (!trimmed || !shellBridge) {
      return;
    }

    const el = containerRef.current;
    if (!el) {
      return;
    }

    const session = createWorkspaceTerminalSession({
      container: el,
      cwd: trimmed,
      bridge: shellBridge,
      onTitleChange: (title) => onTitleChangeRef.current?.(title),
      onEmbedError: (message) => setEmbedErrorResult({ key: terminalSessionKey, message }),
      shellExitedMessage: (exitCode) => tRef.current("workspace.terminalExited", { exitCode }),
      isResizeSuspended: () => suspendResizeRef.current,
    });
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) {
        setTerminalResult({ key: terminalSessionKey, terminal: session.terminal });
      }
    });
    sessionScheduleFitRef.current = session.scheduleFit;

    return () => {
      cancelled = true;
      session.dispose();
      sessionScheduleFitRef.current = null;
    };
  }, [terminalSessionKey, trimmed]);

  useEffect(() => {
    if (!suspendTerminalResize) {
      sessionScheduleFitRef.current?.();
    }
  }, [suspendTerminalResize]);

  const openExternal = (): void => {
    if (!shell || !trimmed) {
      return;
    }
    void shell.openSystemTerminal(trimmed);
  };

  if (!trimmed) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <EmptyCard
          className="w-full"
          role="status"
          icon={<TerminalIcon strokeWidth={1.75} />}
          title={t("workspace.noWorkspaceTitle")}
          description={t("workspace.openWorkspaceToUse")}
        />
      </div>
    );
  }

  if (!canEmbed) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <EmptyCard
          className="w-full"
          role="status"
          icon={<TerminalIcon strokeWidth={1.75} />}
          title={t("workspace.terminalDesktopOnlyTitle")}
          description={t("workspace.terminalDesktopOnly")}
        />
      </div>
    );
  }

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-hidden">
      {embedError ? (
        <div className="flex shrink-0 flex-col gap-2 p-4" role="alert">
          <p className="text-xs text-destructive">{embedError}</p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setEmbedErrorResult({ key: terminalSessionKey, message: null });
                setRetryNonce((n) => n + 1);
              }}
            >
              {t("common.retry")}
            </Button>
            <Button type="button" variant="secondary" size="sm" onClick={openExternal}>
              {t("workspace.openSystemTerminal")}
            </Button>
          </div>
        </div>
      ) : null}
      <WorkspaceTerminalContextMenu terminal={terminal}>
        <div
          ref={containerRef}
          dir="ltr"
          className={cn(
            "workspace-terminal-xterm min-h-0 min-w-0 flex-1 overflow-hidden",
            desktopTranslucencyTerminalTintClass(useTranslucency),
            embedError ? "hidden" : "block",
          )}
        />
      </WorkspaceTerminalContextMenu>
      <TerminalSelectionMenu
        containerRef={containerRef}
        terminal={terminal}
        terminalDisplayName={terminalDisplayName}
        onTerminalAddToThread={onTerminalAddToThread}
      />
    </div>
  );
}
