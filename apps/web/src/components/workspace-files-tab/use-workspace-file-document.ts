import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import type { HostApi } from "@/host-api";
import { workspaceContentInvalidationTouchesPath } from "@/lib/workspace-content-invalidation";
import type {
  PlanSnapshot,
  WorkspaceContentInvalidation,
  WorkspaceReadTextFileResult,
  WriteHostTextFileRequest,
  WriteWorkspaceTextFileRequest,
} from "@spiritagent/api/types";
import {
  buildInitialDocumentState,
  buildLoadedDocFromReadResult,
  describeError,
  pathBasename,
} from "./helpers";
import type { LoadedDoc, SelectedEntry } from "./types";

export type UseWorkspaceFileDocumentOptions = {
  api: HostApi | null;
  selectedEntry: SelectedEntry;
  selectedPath: string;
  workspaceRoot: string;
  plan: PlanSnapshot;
  planLabel: string;
  readWorkspaceTextFile: (relativePath: string) => Promise<WorkspaceReadTextFileResult>;
  writeWorkspaceTextFile: (request: WriteWorkspaceTextFileRequest) => Promise<void>;
  readHostTextFile: (absolutePath: string) => Promise<WorkspaceReadTextFileResult>;
  writeHostTextFile: (request: WriteHostTextFileRequest) => Promise<void>;
  workspaceContentInvalidation?: WorkspaceContentInvalidation;
  onClearEditorRevealLocation: () => void;
};

export function useWorkspaceFileDocument({
  api,
  selectedEntry,
  selectedPath,
  workspaceRoot,
  plan,
  planLabel,
  readWorkspaceTextFile,
  writeWorkspaceTextFile,
  readHostTextFile,
  writeHostTextFile,
  workspaceContentInvalidation,
  onClearEditorRevealLocation,
}: UseWorkspaceFileDocumentOptions) {
  const [doc, setDoc] = useState<LoadedDoc | null>(null);
  const [saveError, setSaveError] = useState("");
  const [draftText, setDraftText] = useState("");
  const [savedText, setSavedText] = useState("");

  const journalFlushRef = useRef<{ path: string; baseline: string; current: string } | null>(null);
  const selectedEntryRef = useRef(selectedEntry);
  const draftSavedRef = useRef({ draftText, savedText });
  const workspaceContentInvalidationRef = useRef(workspaceContentInvalidation);
  useLayoutEffect(() => {
    selectedEntryRef.current = selectedEntry;
    draftSavedRef.current = { draftText, savedText };
    workspaceContentInvalidationRef.current = workspaceContentInvalidation;
  });

  useEffect(() => {
    if (!api || !selectedPath) {
      return;
    }
    const prev = journalFlushRef.current;
    if (prev && prev.path !== selectedPath) {
      void api.recordCodeCompletionFileState({
        relativePath: prev.path,
        baselineText: prev.baseline,
        currentText: prev.current,
      });
    }
    journalFlushRef.current = {
      path: selectedPath,
      baseline: savedText,
      current: draftText,
    };
  }, [api, selectedPath, savedText, draftText]);

  const documentStateKey = selectedEntry
    ? selectedEntry.kind === "plan"
      ? `plan\u0000${plan.exists}\u0000${plan.content ?? ""}\u0000${plan.path}`
      : selectedEntry.kind === "external"
        ? `external\u0000${selectedEntry.absolutePath}`
        : `workspace\u0000${selectedEntry.relativePath}`
    : "";
  const [previousDocumentStateKey, setPreviousDocumentStateKey] = useState(documentStateKey);
  if (previousDocumentStateKey !== documentStateKey) {
    setPreviousDocumentStateKey(documentStateKey);
    setSaveError("");
    const initial = buildInitialDocumentState(selectedEntry, plan, planLabel);
    setDoc(initial.doc);
    setDraftText(initial.text);
    setSavedText(initial.text);
    if (!selectedEntry) {
      onClearEditorRevealLocation();
    }
  }

  useEffect(() => {
    if (!selectedEntry || selectedEntry.kind === "plan") {
      return;
    }
    const filePath =
      selectedEntry.kind === "external" ? selectedEntry.absolutePath : selectedEntry.relativePath;
    const readFile = selectedEntry.kind === "external" ? readHostTextFile : readWorkspaceTextFile;
    let cancelled = false;
    void readFile(filePath)
      .then((result) => {
        if (cancelled) {
          return;
        }
        const loaded = buildLoadedDocFromReadResult(selectedEntry, filePath, workspaceRoot, result);
        setDraftText(loaded.text);
        setSavedText(loaded.text);
        setDoc(loaded.doc);
      })
      .catch((error) => {
        if (!cancelled) {
          setDraftText("");
          setSavedText("");
          setDoc({
            status: "error",
            message: describeError(error),
            readOnly: false,
            title: pathBasename(filePath),
            subtitle: filePath,
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [readHostTextFile, readWorkspaceTextFile, selectedEntry, workspaceRoot]);

  useEffect(() => {
    const invalidation = workspaceContentInvalidationRef.current;
    const invalidationRevision = workspaceContentInvalidation?.revision;
    if (!invalidation || invalidationRevision === undefined || invalidationRevision <= 0) {
      return;
    }
    const entry = selectedEntryRef.current;
    if (!entry || entry.kind !== "workspace") {
      return;
    }
    const { draftText: currentDraft, savedText: currentSaved } = draftSavedRef.current;
    if (currentDraft !== currentSaved) {
      return;
    }
    if (!workspaceContentInvalidationTouchesPath(invalidation, entry.relativePath)) {
      return;
    }

    let cancelled = false;
    void readWorkspaceTextFile(entry.relativePath)
      .then((result) => {
        if (cancelled || result.binary || result.image || result.text === currentDraft) {
          return;
        }
        setDraftText(result.text);
        setSavedText(result.text);
        setDoc((prev) =>
          prev?.status === "ready"
            ? { ...prev, text: result.text }
            : {
                status: "ready",
                text: result.text,
                readOnly: false,
                title: pathBasename(entry.relativePath),
                subtitle: entry.relativePath,
              },
        );
      })
      .catch(() => {
        // Keep the current buffer when a background reload fails; the next invalidation retries.
      });
    return () => {
      cancelled = true;
    };
  }, [readWorkspaceTextFile, workspaceContentInvalidation?.revision]);

  const onEditorSave = useCallback(
    async (text: string) => {
      if (
        !selectedEntry ||
        (selectedEntry.kind !== "workspace" && selectedEntry.kind !== "external")
      ) {
        return;
      }
      setSaveError("");
      try {
        if (selectedEntry.kind === "external") {
          await writeHostTextFile({ absolutePath: selectedEntry.absolutePath, text });
        } else {
          await writeWorkspaceTextFile({ relativePath: selectedEntry.relativePath, text });
        }
        setDoc((current) => (current?.status === "ready" ? { ...current, text } : current));
        setDraftText(text);
        setSavedText(text);
      } catch (error) {
        setSaveError(describeError(error));
        throw error;
      }
    },
    [selectedEntry, writeHostTextFile, writeWorkspaceTextFile],
  );

  return {
    doc,
    saveError,
    draftText,
    setDraftText,
    savedText,
    onEditorSave,
  };
}
