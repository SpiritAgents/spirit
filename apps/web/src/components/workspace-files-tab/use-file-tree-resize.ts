import { resizeCursor, useDragResizeCursor } from "@spiritagent/ui/resize-cursor";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from "react";

import {
  WORKSPACE_FILES_TREE_DEFAULT_WIDTH_PX,
  WORKSPACE_FILES_TREE_MIN_WIDTH_PX,
  computeWorkspaceFilesTreeMaxWidthPx,
  readWorkspaceFilesTreeWidthPx,
  writeWorkspaceFilesTreeWidthPx,
} from "@/lib/layout-prefs";
import { computeWindowSplitterNextValue } from "@/lib/window-splitter-keyboard";
import { useIsRtl } from "@/lib/direction";

export function useFileTreeResize() {
  const isRtl = useIsRtl();
  const splitContainerRef = useRef<HTMLDivElement>(null);
  const fileTreeDragRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const latestFileTreeWidthPxRef = useRef(readWorkspaceFilesTreeWidthPx());
  const [fileTreeWidthPx, setFileTreeWidthPx] = useState(() => readWorkspaceFilesTreeWidthPx());
  const [isResizingFileTree, setIsResizingFileTree] = useState(false);
  const [splitContainerWidthPx, setSplitContainerWidthPx] = useState(0);
  const [splitContainerElement, setSplitContainerElement] = useState<HTMLDivElement | null>(null);
  const fileTreeDragCursor = useDragResizeCursor();

  useLayoutEffect(() => {
    latestFileTreeWidthPxRef.current = fileTreeWidthPx;
  });

  const handleSplitContainerRef = useCallback((node: HTMLDivElement | null) => {
    splitContainerRef.current = node;
    setSplitContainerElement(node);
  }, []);

  const maxFileTreeWidthPx = useMemo(
    () =>
      splitContainerWidthPx > 0
        ? computeWorkspaceFilesTreeMaxWidthPx(splitContainerWidthPx)
        : computeWorkspaceFilesTreeMaxWidthPx(1200),
    [splitContainerWidthPx],
  );

  const clampFileTreeWidth = useCallback(
    (value: number) =>
      Math.min(maxFileTreeWidthPx, Math.max(WORKSPACE_FILES_TREE_MIN_WIDTH_PX, value)),
    [maxFileTreeWidthPx],
  );

  useEffect(() => {
    const container = splitContainerElement;
    if (!container) {
      return;
    }
    const syncContainerWidth = () => {
      setSplitContainerWidthPx(container.clientWidth);
    };
    syncContainerWidth();
    const observer = new ResizeObserver(syncContainerWidth);
    observer.observe(container);
    return () => observer.disconnect();
  }, [splitContainerElement]);

  if (fileTreeWidthPx > maxFileTreeWidthPx) {
    setFileTreeWidthPx(clampFileTreeWidth(fileTreeWidthPx));
  }

  const onFileTreeResizePointerDown = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      event.preventDefault();
      setIsResizingFileTree(true);
      fileTreeDragRef.current = { startX: event.clientX, startWidth: fileTreeWidthPx };
      fileTreeDragCursor.start(
        resizeCursor(
          fileTreeWidthPx,
          WORKSPACE_FILES_TREE_MIN_WIDTH_PX,
          maxFileTreeWidthPx,
          isRtl ? "left" : "right",
        ),
      );
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    [fileTreeDragCursor, fileTreeWidthPx, isRtl, maxFileTreeWidthPx],
  );

  const onFileTreeResizePointerMove = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      const drag = fileTreeDragRef.current;
      if (!drag) {
        return;
      }
      const delta = isRtl ? drag.startX - event.clientX : event.clientX - drag.startX;
      const next = clampFileTreeWidth(drag.startWidth + delta);
      fileTreeDragCursor.update(
        resizeCursor(
          next,
          WORKSPACE_FILES_TREE_MIN_WIDTH_PX,
          maxFileTreeWidthPx,
          isRtl ? "left" : "right",
        ),
      );
      latestFileTreeWidthPxRef.current = next;
      setFileTreeWidthPx(next);
    },
    [clampFileTreeWidth, fileTreeDragCursor, isRtl, maxFileTreeWidthPx],
  );

  const endFileTreeResize = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      fileTreeDragCursor.end();
      setIsResizingFileTree(false);
      if (fileTreeDragRef.current) {
        const containerWidth = splitContainerRef.current?.clientWidth ?? 0;
        writeWorkspaceFilesTreeWidthPx(
          latestFileTreeWidthPxRef.current,
          containerWidth > 0 ? containerWidth : undefined,
        );
      }
      fileTreeDragRef.current = null;
      try {
        event.currentTarget.releasePointerCapture(event.pointerId);
      } catch {
        // already released
      }
    },
    [fileTreeDragCursor],
  );

  const commitFileTreeWidth = useCallback(
    (nextWidth: number) => {
      const clamped = clampFileTreeWidth(nextWidth);
      latestFileTreeWidthPxRef.current = clamped;
      setFileTreeWidthPx(clamped);
      const containerWidth = splitContainerRef.current?.clientWidth ?? 0;
      writeWorkspaceFilesTreeWidthPx(clamped, containerWidth > 0 ? containerWidth : undefined);
    },
    [clampFileTreeWidth],
  );

  const onFileTreeResizeKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }
      const next = computeWindowSplitterNextValue(event.key, event.shiftKey, {
        orientation: "vertical",
        value: fileTreeWidthPx,
        min: WORKSPACE_FILES_TREE_MIN_WIDTH_PX,
        max: maxFileTreeWidthPx,
        step: 16,
        largeStep: 48,
        defaultValue: WORKSPACE_FILES_TREE_DEFAULT_WIDTH_PX,
        invert: isRtl,
      });
      if (next === null) {
        return;
      }
      event.preventDefault();
      commitFileTreeWidth(next);
    },
    [commitFileTreeWidth, fileTreeWidthPx, isRtl, maxFileTreeWidthPx],
  );

  const onFileTreeResizeDoubleClick = useCallback(() => {
    commitFileTreeWidth(WORKSPACE_FILES_TREE_DEFAULT_WIDTH_PX);
  }, [commitFileTreeWidth]);

  return {
    fileTreeWidthPx,
    maxFileTreeWidthPx,
    isResizingFileTree,
    handleSplitContainerRef,
    onFileTreeResizePointerDown,
    onFileTreeResizePointerMove,
    endFileTreeResize,
    onFileTreeResizeKeyDown,
    onFileTreeResizeDoubleClick,
  };
}
