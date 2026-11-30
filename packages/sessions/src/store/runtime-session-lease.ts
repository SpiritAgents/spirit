import type { BackgroundTaskRecord } from "@spiritagent/agent-core";

import { isBackgroundTaskOwnerAlive } from "../background-task-owner.js";
import { openSessionStore } from "./session-store.js";

export interface RuntimeSessionLease {
  release(): Promise<void>;
}

/** Claims a session for one runtime; a lease whose owner process is gone is taken over. */
export async function acquireRuntimeSessionLease(
  spiritDataDir: string,
  sessionId: string,
  owner: BackgroundTaskRecord["owner"],
): Promise<RuntimeSessionLease> {
  const lease = await openSessionStore(spiritDataDir).acquireLease(sessionId, owner, (previous) =>
    isBackgroundTaskOwnerAlive(spiritDataDir, previous),
  );
  return {
    async release() {
      lease.release();
    },
  };
}
