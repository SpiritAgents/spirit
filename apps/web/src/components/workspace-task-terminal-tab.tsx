import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import "@xterm/xterm/css/xterm.css";

import { Terminal as TerminalIcon } from "lucide-react";

import { getElectronShellBridge } from "@/adapters/electron";

import { EmptyCard } from "@spiritagent/ui/empty";

import { desktopTranslucencyTerminalTintClass } from "@/lib/desktop-translucency-surface";
import { disposeTaskTerminal, registerTaskTerminal } from "@/lib/task-terminal-registry";
import { createWorkspaceTaskTerminalSession } from "@/lib/workspace-task-terminal";
import { WorkspaceTerminalContextMenu } from "@/components/workspace-terminal-context-menu";
import { cn } from "@spiritagent/ui/cn";
import type { Terminal } from "@xterm/xterm";

export type WorkspaceTaskTerminalTabProps = {
  tabId: string;
  taskKey: string;
  onTitleChange?: (title: string | undefined) => void;
  /** True while the sidebar is being continuously drag-resized; pauses terminal fit until release. */
  suspendTerminalResize?: boolean;
  /** Windows Mica / macOS Vibrancy: the terminal keeps higher opacity to ensure ANSI readability. */
  useTranslucency?: boolean;
};

/** Mounts one task terminal session into the tab and registers it for the task coordinator. */
export function WorkspaceTaskTerminalTab({
  tabId,
  taskKey,
  onTitleChange,
  suspendTerminalResize = false,
  useTranslucency = false,
}: WorkspaceTaskTerminalTabProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [terminal, setTerminal] = useState<Terminal | null>(null);
  const onTitleChangeRef = useRef(onTitleChange);
  const suspendResizeRef = useRef(suspendTerminalResize);
  const { t } = useTranslation();
  const tRef = useRef(t);
  useEffect(() => {
    onTitleChangeRef.current = onTitleChange;
  });
  useEffect(() => {
    suspendResizeRef.current = suspendTerminalResize;
  });
  useEffect(() => {
    tRef.current = t;
  });

  const canEmbed = Boolean(getElectronShellBridge());

  useEffect(() => {
    const el = containerRef.current;
    const shell = getElectronShellBridge();
    if (!el || !shell) {
      return;
    }
    const session = createWorkspaceTaskTerminalSession({
      container: el,
      bridge: shell,
      onTitleChange: (title) => onTitleChangeRef.current?.(title),
      exitedMessage: (exitCode) => tRef.current("workspace.terminalExited", { exitCode }),
      isResizeSuspended: () => suspendResizeRef.current,
    });
    setTerminal(session.terminal);
    registerTaskTerminal(tabId, { session, taskKey, running: false });
    return () => {
      setTerminal(null);
      disposeTaskTerminal(tabId);
    };
  }, [tabId, taskKey]);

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
    <WorkspaceTerminalContextMenu terminal={terminal}>
      <div
        ref={containerRef}
        dir="ltr"
        className={cn(
          "workspace-terminal-xterm min-h-0 min-w-0 flex-1 overflow-hidden",
          desktopTranslucencyTerminalTintClass(useTranslucency),
        )}
      />
    </WorkspaceTerminalContextMenu>
  );
}
