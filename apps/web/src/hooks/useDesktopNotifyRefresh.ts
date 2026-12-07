import { useEffect, useEffectEvent } from "react";

/** Re-reads host state when the main process changed it outside the renderer (e.g. a notification action). */
export function useDesktopNotifyRefresh(onRefresh: () => void): void {
  const refresh = useEffectEvent(onRefresh);

  useEffect(() => {
    const bridge = window.spiritDesktop;
    if (!bridge?.subscribeNotifyRefresh) {
      return;
    }
    return bridge.subscribeNotifyRefresh(() => {
      refresh();
    });
  }, []);
}
