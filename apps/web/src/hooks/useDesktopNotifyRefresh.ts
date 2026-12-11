import { useEffect, useEffectEvent } from "react";
import { getElectronShellBridge } from "@/adapters/electron";

/** Re-reads host state when the main process changed it outside the renderer (e.g. a notification action). */
export function useDesktopNotifyRefresh(onRefresh: () => void): void {
  const refresh = useEffectEvent(onRefresh);

  useEffect(() => {
    const shell = getElectronShellBridge();
    if (!shell) {
      return;
    }
    return shell.subscribeNotifyRefresh(() => {
      refresh();
    });
  }, []);
}
