import { useState } from "react";

export function useSettledSidebarActiveSessionId(
  activeSessionId: string | null,
  navigationPending: boolean,
): string | null {
  const [snapshot, setSnapshot] = useState({ activeSessionId, navigationPending });
  if (
    snapshot.activeSessionId !== activeSessionId ||
    snapshot.navigationPending !== navigationPending
  ) {
    setSnapshot({
      activeSessionId: navigationPending ? snapshot.activeSessionId : activeSessionId,
      navigationPending,
    });
  }
  return navigationPending ? snapshot.activeSessionId : activeSessionId;
}
