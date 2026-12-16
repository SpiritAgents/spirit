import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";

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

  const activeJournalPathRef = useRef<string | null>(null);
  const journalSnapshotRef = useRef<{ path: string; baseline: string; current: string } | null>(
    null,
  );
  const documentTargetKeyRef = useRef<string | null>(null);
  const documentGenerationRef = useRef(0);
  const selectedEntryRef = useRef(selectedEntry);
  const draftSavedRef = useRef({ draftText, savedText });
  const workspaceContentInvalidationRef = useRef(workspaceContentInvalidation);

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

  useLayoutEffect(() => {
    selectedEntryRef.current = selectedEntry;
    draftSavedRef.current = { draftText, savedText };
    workspaceContentInvalidationRef.current = workspaceContentInvalidation;
    if (selectedPath && activeJournalPathRef.current === selectedPath) {
      journalSnapshotRef.current = {
        path: selectedPath,
        baseline: savedText,
        current: draftText,
      };
    }
  });

  const documentTargetKey = `${workspaceRoot}\u0000${documentStateKey}`;
  useLayoutEffect(() => {
    if (documentTargetKeyRef.current !== documentTargetKey) {
      documentTargetKeyRef.current = documentTargetKey;
      documentGenerationRef.current += 1;
    }
  }, [documentTargetKey]);

  const updateDraftText = useCallback((nextText: string) => {
    draftSavedRef.current = { ...draftSavedRef.current, draftText: nextText };
    setDraftText(nextText);
  }, []);

  useEffect(() => {
    if (!api || !selectedPath) {
      return;
    }
    activeJournalPathRef.current = selectedPath;
    journalSnapshotRef.current = {
      path: selectedPath,
      baseline: draftSavedRef.current.savedText,
      current: draftSavedRef.current.draftText,
    };
    return () => {
      const snapshot = journalSnapshotRef.current;
      activeJournalPathRef.current = null;
      journalSnapshotRef.current = null;
      if (snapshot && snapshot.path === selectedPath) {
        void api.recordCodeCompletionFileState({
          relativePath: snapshot.path,
          baselineText: snapshot.baseline,
          currentText: snapshot.current,
        });
      }
    };
  }, [api, selectedPath]);

  const selectedEntryKind = selectedEntry?.kind ?? null;
  const selectedFilePath =
    selectedEntry?.kind === "external"
      ? selectedEntry.absolutePath
      : selectedEntry?.kind === "workspace"
        ? selectedEntry.relativePath
        : null;

  const readSelectedFile = useEffectEvent((kind: "external" | "workspace", filePath: string) =>
    kind === "external" ? readHostTextFile(filePath) : readWorkspaceTextFile(filePath),
  );

  useEffect(() => {
    if (
      (selectedEntryKind !== "external" && selectedEntryKind !== "workspace") ||
      !selectedFilePath
    ) {
      return;
    }
    const targetEntry =
      selectedEntryKind === "external"
        ? ({ kind: "external", absolutePath: selectedFilePath } as const)
        : ({ kind: "workspace", relativePath: selectedFilePath } as const);
    let cancelled = false;
    void readSelectedFile(selectedEntryKind, selectedFilePath)
      .then((result) => {
        if (cancelled) {
          return;
        }
        const loaded = buildLoadedDocFromReadResult(
          targetEntry,
          selectedFilePath,
          workspaceRoot,
          result,
        );
        draftSavedRef.current = { draftText: loaded.text, savedText: loaded.text };
        setDraftText(loaded.text);
        setSavedText(loaded.text);
        setDoc(loaded.doc);
      })
      .catch((error) => {
        if (!cancelled) {
          draftSavedRef.current = { draftText: "", savedText: "" };
          setDraftText("");
          setSavedText("");
          setDoc({
            status: "error",
            message: describeError(error),
            readOnly: false,
            title: pathBasename(selectedFilePath),
            subtitle: selectedFilePath,
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [selectedEntryKind, selectedFilePath, workspaceRoot]);

  const readWorkspaceFileForInvalidation = useEffectEvent((relativePath: string) =>
    readWorkspaceTextFile(relativePath),
  );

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

    const generation = documentGenerationRef.current;
    const targetPath = entry.relativePath;
    let cancelled = false;
    void readWorkspaceFileForInvalidation(targetPath)
      .then((result) => {
        if (cancelled || documentGenerationRef.current !== generation) {
          return;
        }
        const latestEntry = selectedEntryRef.current;
        if (
          !latestEntry ||
          latestEntry.kind !== "workspace" ||
          latestEntry.relativePath !== targetPath
        ) {
          return;
        }
        const latestDraftSaved = draftSavedRef.current;
        if (latestDraftSaved.draftText !== latestDraftSaved.savedText) {
          return;
        }
        if (result.binary || result.image || result.text === latestDraftSaved.draftText) {
          return;
        }
        draftSavedRef.current = { draftText: result.text, savedText: result.text };
        setDraftText(result.text);
        setSavedText(result.text);
        setDoc((prev) =>
          prev?.status === "ready"
            ? { ...prev, text: result.text }
            : {
                status: "ready",
                text: result.text,
                readOnly: false,
                title: pathBasename(targetPath),
                subtitle: targetPath,
              },
        );
      })
      .catch(() => {
        // Keep the current buffer when a background reload fails; the next invalidation retries.
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceContentInvalidation?.revision]);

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
        draftSavedRef.current = { draftText: text, savedText: text };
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
    setDraftText: updateDraftText,
    savedText,
    onEditorSave,
  };
}
