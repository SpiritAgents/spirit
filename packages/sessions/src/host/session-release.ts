import { closeRemoteDesktopRuntime } from "./remote-runtime.js";
import type { SessionBundle } from "./session-bundle.js";
import { deleteDaemonSession, discardDraftSession } from "./daemon-sessions.js";

/**
 * Lets go of a bundle that is no longer loaded: detaches from its daemon session, and removes
 * the session from the daemon when it is a draft that never ran a turn.
 */
export async function releaseSessionBundle(bundle: SessionBundle): Promise<void> {
  const runtime = bundle.runtime;
  bundle.runtime = undefined;
  await closeRemoteDesktopRuntime(runtime);
  if (bundle.draft && bundle.storedInDaemon) {
    bundle.storedInDaemon = false;
    await discardDraftSession(bundle.id);
  }
}

/** Removes the side chat a split pane showed before it was given a new one. */
export async function deleteSideChatSession(bundle: SessionBundle): Promise<void> {
  if (bundle.draft) {
    await releaseSessionBundle(bundle);
    return;
  }
  const runtime = bundle.runtime;
  bundle.runtime = undefined;
  await closeRemoteDesktopRuntime(runtime);
  bundle.storedInDaemon = false;
  await deleteDaemonSession(bundle.id);
}
