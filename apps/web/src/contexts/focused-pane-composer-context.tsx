import {
  createContext,
  useContext,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";

import type { ComposerRichInputHandle } from "@spiritagent/ui/composer";

import type { ComposerDockSectionProps } from "@/components/conversation/conversation-view";
import type { useDesktopRuntime } from "@/hooks/useDesktopRuntime";
import type { useWorkspaceToolsController } from "@/hooks/useWorkspaceToolsController";
import type { DesktopSnapshot } from "@/types";

type DesktopRuntime = ReturnType<typeof useDesktopRuntime>;
type WorkspaceTools = ReturnType<typeof useWorkspaceToolsController>;

/**
 * Live composer state & callbacks published by the currently focused conversation pane.
 * Consumed by the fullscreen workspace tools floating composer so both views share a single
 * source of truth (drafts, attachments, model, busy/abort state, and target thread).
 */
export type FocusedPaneComposerBinding = {
  paneId: string;
  sessionId: string;
  snapshot: DesktopSnapshot | null;
  baseSnapshot: DesktopSnapshot | null;
  runtime: DesktopRuntime;
  workspaceTools: WorkspaceTools;
  activeSessionReadOnly: boolean;
  composerDock: ComposerDockSectionProps;
  onPaneKeyDown?: (event: ReactKeyboardEvent<HTMLElement>) => void;
};

type Listener = () => void;

export type FocusedPaneComposerStore = {
  publishFocusedBinding(binding: FocusedPaneComposerBinding): void;
  clearFocusedBinding(paneId: string): void;
  setFloatingActive(active: boolean): void;
  getBinding(): FocusedPaneComposerBinding | null;
  getFloatingActive(): boolean;
  subscribeBinding(listener: Listener): () => void;
  subscribeFloatingActive(listener: Listener): () => void;
};

function createFocusedPaneComposerStore(): FocusedPaneComposerStore {
  let binding: FocusedPaneComposerBinding | null = null;
  let floatingActive = false;
  const bindingListeners = new Set<Listener>();
  const floatingListeners = new Set<Listener>();

  const emitBinding = () => {
    for (const listener of bindingListeners) {
      listener();
    }
  };

  const emitFloating = () => {
    for (const listener of floatingListeners) {
      listener();
    }
  };

  return {
    publishFocusedBinding(next) {
      binding = next;
      emitBinding();
    },
    clearFocusedBinding(paneId) {
      if (binding?.paneId !== paneId) {
        return;
      }
      binding = null;
      emitBinding();
    },
    setFloatingActive(active) {
      if (floatingActive === active) {
        return;
      }
      floatingActive = active;
      emitFloating();
    },
    getBinding() {
      return binding;
    },
    getFloatingActive() {
      return floatingActive;
    },
    subscribeBinding(listener) {
      bindingListeners.add(listener);
      return () => {
        bindingListeners.delete(listener);
      };
    },
    subscribeFloatingActive(listener) {
      floatingListeners.add(listener);
      return () => {
        floatingListeners.delete(listener);
      };
    },
  };
}

const FocusedPaneComposerContext = createContext<FocusedPaneComposerStore | null>(null);

/** Binds a live ComposerRichInputHandle into a shared controller ref and returns a cleanup that clears it only if still active. */
export function bindSharedRichInputHandle(
  targetRef: RefObject<ComposerRichInputHandle | null>,
  handle: ComposerRichInputHandle | null,
): () => void {
  targetRef.current = handle;
  return () => {
    if (targetRef.current === handle) {
      targetRef.current = null;
    }
  };
}

export function FocusedPaneComposerProvider({ children }: { children: ReactNode }) {
  const [store] = useState(createFocusedPaneComposerStore);
  return (
    <FocusedPaneComposerContext.Provider value={store}>
      {children}
    </FocusedPaneComposerContext.Provider>
  );
}

export function useFocusedPaneComposerStore(): FocusedPaneComposerStore | null {
  return useContext(FocusedPaneComposerContext);
}

const noopSubscribe = () => () => {};
const getNullBinding = () => null;
const getFalse = () => false;

export function useFocusedPaneComposerBinding(): FocusedPaneComposerBinding | null {
  const store = useContext(FocusedPaneComposerContext);
  return useSyncExternalStore(
    store ? store.subscribeBinding : noopSubscribe,
    store ? store.getBinding : getNullBinding,
    getNullBinding,
  );
}

export function useFocusedPaneComposerFloatingActive(): boolean {
  const store = useContext(FocusedPaneComposerContext);
  return useSyncExternalStore(
    store ? store.subscribeFloatingActive : noopSubscribe,
    store ? store.getFloatingActive : getFalse,
    getFalse,
  );
}
