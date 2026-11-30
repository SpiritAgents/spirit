import type { SessionRegistry } from "./session-registry.js";

export interface PaneSessionScopeHostContext {
  sessionRegistry(): SessionRegistry;
  syncActiveRuntimePointer(): void;
}

/** Temporarily activate a split pane session for turn commands, then restore foreground. */
export async function withOptionalPaneSessionActivation<T>(
  ctx: PaneSessionScopeHostContext,
  sessionPath: string | undefined,
  run: () => Promise<T>,
): Promise<T> {
  const trimmed = sessionPath?.trim();
  if (!trimmed) {
    return run();
  }

  const registry = ctx.sessionRegistry();
  const resolved = trimmed;
  const previousActive = registry.getActive();
  const previousActiveId = registry.activeSessionId();
  let restored = false;

  const restore = () => {
    if (!restored && previousActive && previousActiveId) {
      registry.activate(previousActive);
      ctx.syncActiveRuntimePointer();
      restored = true;
    }
  };

  try {
    const target = registry.get(resolved);
    if (!target) {
      throw new Error("Session not found.");
    }
    if (registry.getActive() !== target) {
      registry.activate(target);
      ctx.syncActiveRuntimePointer();
    }
    return await run();
  } finally {
    restore();
  }
}
