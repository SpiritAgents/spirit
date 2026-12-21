import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import {
  countPanes,
  repositionPane,
  swapAdjacentPanes,
  type PaneDropZone,
  type PaneRepositionZone,
  type SplitLayoutNode,
} from "@/lib/conversation-split-layout";
import type { DesktopSnapshot } from "@spiritagent/api/types";
import { persistBinding } from "./layout-helpers";
import type { SidebarSessionDragPayload } from "./types";

export interface UseSplitPaneDragOptions {
  layoutRef: MutableRefObject<SplitLayoutNode | null>;
  snapshotRef: MutableRefObject<DesktopSnapshot | null>;
  setLayout: Dispatch<SetStateAction<SplitLayoutNode | null>>;
}

export function useSplitPaneDrag({ layoutRef, snapshotRef, setLayout }: UseSplitPaneDragOptions) {
  const [paneDragActive, setPaneDragActive] = useState(false);
  const [paneDragSourcePaneId, setPaneDragSourcePaneId] = useState<string | null>(null);
  const [paneDropTarget, setPaneDropTargetState] = useState<{
    paneId: string;
    zone: PaneDropZone;
  } | null>(null);
  const [sidebarSessionDragPayload, setSidebarSessionDragPayload] =
    useState<SidebarSessionDragPayload | null>(null);
  const sidebarSessionDragPayloadRef = useRef<SidebarSessionDragPayload | null>(null);
  const dragSourcePaneIdRef = useRef<string | null>(null);

  const sidebarSessionDragActive = sidebarSessionDragPayload !== null;

  const setPaneDropTarget = useCallback((target: { paneId: string; zone: PaneDropZone } | null) => {
    setPaneDropTargetState((current) => {
      if (current?.paneId === target?.paneId && current?.zone === target?.zone) {
        return current;
      }
      return target;
    });
  }, []);

  // Clear the target synchronously when the pointer is not over a valid drop zone (dragLeave may misfire when quickly sweeping across the source panel).
  useEffect(() => {
    if (!paneDragActive && !sidebarSessionDragActive) {
      return;
    }
    const sourcePaneId = paneDragSourcePaneId;
    const handleDocumentDragOver = (event: DragEvent) => {
      const hit = document.elementFromPoint(event.clientX, event.clientY);
      if (!(hit instanceof Element)) {
        setPaneDropTarget(null);
        return;
      }
      const zoneEl = hit.closest("[data-pane-drop-zone]");
      if (zoneEl instanceof HTMLElement) {
        const hostEl = zoneEl.closest("[data-pane-drop-host]");
        const hostPaneId = hostEl?.getAttribute("data-pane-drop-host");
        if (hostPaneId && (sidebarSessionDragActive || hostPaneId !== sourcePaneId)) {
          return;
        }
      }
      setPaneDropTarget(null);
    };
    document.addEventListener("dragover", handleDocumentDragOver);
    return () => document.removeEventListener("dragover", handleDocumentDragOver);
  }, [paneDragActive, paneDragSourcePaneId, setPaneDropTarget, sidebarSessionDragActive]);

  const repositionPaneById = useCallback(
    (sourcePaneId: string, targetPaneId: string, zone: PaneRepositionZone) => {
      const current = layoutRef.current;
      if (!current) {
        return;
      }
      const next = repositionPane(current, sourcePaneId, targetPaneId, zone) ?? current;
      layoutRef.current = next;
      setLayout(next);
      if (countPanes(next) > 1) {
        persistBinding(next, snapshotRef);
      }
    },
    [layoutRef, setLayout, snapshotRef],
  );

  const startPaneDrag = useCallback(
    (paneId: string) => {
      const current = layoutRef.current;
      if (!current || countPanes(current) <= 1) {
        return;
      }
      dragSourcePaneIdRef.current = paneId;
      setPaneDragSourcePaneId(paneId);
      setPaneDragActive(true);
    },
    [layoutRef],
  );

  const clearPaneDrag = useCallback(() => {
    dragSourcePaneIdRef.current = null;
    setPaneDragSourcePaneId(null);
    setPaneDropTarget(null);
    setPaneDragActive(false);
  }, [setPaneDropTarget]);

  const completePaneDrop = useCallback(
    (targetPaneId: string, zone: PaneDropZone) => {
      const sourcePaneId = dragSourcePaneIdRef.current;
      dragSourcePaneIdRef.current = null;
      setPaneDragSourcePaneId(null);
      setPaneDropTarget(null);
      setPaneDragActive(false);

      if (!sourcePaneId) {
        return;
      }

      if (zone === "swap") {
        const current = layoutRef.current;
        if (!current) {
          return;
        }
        const next = swapAdjacentPanes(current, sourcePaneId, targetPaneId);
        layoutRef.current = next;
        setLayout(next);
        if (countPanes(next) > 1) {
          persistBinding(next, snapshotRef);
        }
        return;
      }

      repositionPaneById(sourcePaneId, targetPaneId, zone);
    },
    [layoutRef, repositionPaneById, setLayout, setPaneDropTarget, snapshotRef],
  );

  const startSidebarSessionDrag = useCallback((payload: SidebarSessionDragPayload) => {
    sidebarSessionDragPayloadRef.current = payload;
    setSidebarSessionDragPayload(payload);
  }, []);

  const clearSidebarSessionDrag = useCallback(
    (expectedPayload?: SidebarSessionDragPayload) => {
      if (
        expectedPayload !== undefined &&
        sidebarSessionDragPayloadRef.current !== expectedPayload
      ) {
        return;
      }
      sidebarSessionDragPayloadRef.current = null;
      setSidebarSessionDragPayload(null);
      setPaneDropTarget(null);
    },
    [setPaneDropTarget],
  );

  return {
    paneDragActive,
    paneDragSourcePaneId,
    paneDropTarget,
    setPaneDropTarget,
    startPaneDrag,
    clearPaneDrag,
    completePaneDrop,
    sidebarSessionDragPayload,
    sidebarSessionDragActive,
    startSidebarSessionDrag,
    clearSidebarSessionDrag,
  };
}
