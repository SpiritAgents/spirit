import { useEffect, useState } from "react";

import { computeDurationMs } from "./format-ci-duration.js";

export function useElapsedDuration(
  startedAt: string,
  active: boolean,
  completedAt?: string,
): number {
  const [elapsedMs, setElapsedMs] = useState(() =>
    computeDurationMs(startedAt, active ? undefined : completedAt),
  );
  const [previousStartedAt, setPreviousStartedAt] = useState(startedAt);
  const [previousActive, setPreviousActive] = useState(active);
  if (previousStartedAt !== startedAt || previousActive !== active) {
    setPreviousStartedAt(startedAt);
    setPreviousActive(active);
    setElapsedMs(computeDurationMs(startedAt, active ? undefined : completedAt));
  }

  useEffect(() => {
    if (!active) {
      return;
    }

    const tick = () => {
      setElapsedMs(computeDurationMs(startedAt));
    };

    const intervalId = window.setInterval(tick, 1000);
    return () => {
      window.clearInterval(intervalId);
    };
  }, [active, startedAt]);

  return active ? elapsedMs : computeDurationMs(startedAt, completedAt);
}
