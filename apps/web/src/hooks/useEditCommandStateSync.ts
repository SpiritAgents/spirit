import { useCallback, useEffect, useRef, useState } from "react";

import { getElectronShellBridge } from "@/adapters/electron";
import {
  DISABLED_EDIT_COMMAND_STATE,
  editCommandStateKey,
  type EditCommand,
  type EditCommandState,
} from "@/lib/edit-command-state";
import {
  clearPinnedEditCommandTarget,
  dispatchEditCommand,
  queryFocusedEditCommandState,
  subscribeEditCommandTargetsChanged,
} from "@/lib/edit-command-targets";

export function useEditCommandStateSync(): {
  state: EditCommandState;
  flush: (force?: boolean) => void;
  dispatch: (command: EditCommand) => void;
} {
  const [state, setState] = useState<EditCommandState>(DISABLED_EDIT_COMMAND_STATE);
  const lastKeyRef = useRef(editCommandStateKey(DISABLED_EDIT_COMMAND_STATE));

  const flush = useCallback((force = false) => {
    const next = queryFocusedEditCommandState();
    const key = editCommandStateKey(next);
    if (!force && lastKeyRef.current === key) {
      return;
    }
    lastKeyRef.current = key;
    setState(next);
    getElectronShellBridge()?.syncEditCommandState(next);
  }, []);

  const dispatch = useCallback(
    (command: EditCommand) => {
      dispatchEditCommand(command);
      flush(true);
    },
    [flush],
  );

  useEffect(() => {
    const onFocusOrSelection = () => {
      flush();
    };
    const onWindowBlur = () => {
      clearPinnedEditCommandTarget();
      flush();
    };
    const onVisibilityChange = () => {
      if (!document.hidden) {
        flush();
      }
    };
    document.addEventListener("focusin", onFocusOrSelection, true);
    document.addEventListener("focusout", onFocusOrSelection, true);
    document.addEventListener("selectionchange", onFocusOrSelection);
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("focus", onFocusOrSelection);
    window.addEventListener("blur", onWindowBlur);
    const unsubscribeTargets = subscribeEditCommandTargetsChanged(() => {
      flush();
    });
    flush(true);
    return () => {
      document.removeEventListener("focusin", onFocusOrSelection, true);
      document.removeEventListener("focusout", onFocusOrSelection, true);
      document.removeEventListener("selectionchange", onFocusOrSelection);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("focus", onFocusOrSelection);
      window.removeEventListener("blur", onWindowBlur);
      unsubscribeTargets();
    };
  }, [flush]);

  useEffect(() => {
    const shell = getElectronShellBridge();
    if (!shell) {
      return;
    }
    return shell.subscribeEditCommand((command) => {
      dispatchEditCommand(command);
      flush(true);
    });
  }, [flush]);

  useEffect(() => {
    const shell = getElectronShellBridge();
    if (!shell) {
      return;
    }
    return shell.subscribeEditCommandStateRequest(() => {
      flush(true);
    });
  }, [flush]);

  return { state, flush, dispatch };
}
