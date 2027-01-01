import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";

import { workspaceContentInvalidationTouchesPath } from "@/lib/workspace-content-invalidation";
import type {
  WorkspaceContentInvalidation,
  WorkspaceReadTextFileResult,
  WriteHostTextFileRequest,
  WriteWorkspaceTextFileRequest,
} from "@spiritagent/api/types";
import {
  getSelectedEntryIdentity,
  buildLoadedDocFromReadResult,
  describeError,
  pathBasename,
} from "./helpers";
import type { LoadedDoc, SelectedEntry } from "./types";

export type UseWorkspaceFileDocumentOptions = {
  selectedEntry: SelectedEntry;
  selectedPath: string;
  workspaceRoot: string;
  readWorkspaceTextFile: (relativePath: string) => Promise<WorkspaceReadTextFileResult>;
  writeWorkspaceTextFile: (request: WriteWorkspaceTextFileRequest) => Promise<void>;
  readHostTextFile: (absolutePath: string) => Promise<WorkspaceReadTextFileResult>;
  writeHostTextFile: (request: WriteHostTextFileRequest) => Promise<void>;
  workspaceContentInvalidation?: WorkspaceContentInvalidation;
  onClearEditorRevealLocation: () => void;
};

export function useWorkspaceFileDocument({
  selectedEntry,
  selectedPath,
  workspaceRoot,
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

  // Non-Markdown drafts live in Monaco and do not update draftText on each edit.
  const monacoDirtyRef = useRef(false);
  const documentTargetKeyRef = useRef<string | null>(null);
  const documentGenerationRef = useRef(0);
  const selectedEntryRef = useRef(selectedEntry);
  const draftSavedRef = useRef({ draftText, savedText });
  const workspaceContentInvalidationRef = useRef(workspaceContentInvalidation);

  const documentStateKey = getSelectedEntryIdentity(selectedEntry);
  const [previousDocumentStateKey, setPreviousDocumentStateKey] = useState(documentStateKey);
  if (previousDocumentStateKey !== documentStateKey) {
    setPreviousDocumentStateKey(documentStateKey);
    setSaveError("");
    setDoc(
      selectedEntry
        ? { status: "loading", title: pathBasename(selectedPath), subtitle: selectedPath }
        : null,
    );
    setDraftText("");
    setSavedText("");
    if (!selectedEntry) {
      onClearEditorRevealLocation();
    }
  }

  useLayoutEffect(() => {
    selectedEntryRef.current = selectedEntry;
    draftSavedRef.current = { draftText, savedText };
    workspaceContentInvalidationRef.current = workspaceContentInvalidation;
  });

  const documentTargetKey = `${workspaceRoot}\u0000${documentStateKey}`;
  useLayoutEffect(() => {
    if (documentTargetKeyRef.current !== documentTargetKey) {
      documentTargetKeyRef.current = documentTargetKey;
      monacoDirtyRef.current = false;
      documentGenerationRef.current += 1;
    }
  }, [documentTargetKey]);

  useLayoutEffect(() => {
    return () => {
      documentGenerationRef.current += 1;
    };
  }, []);

  const setMonacoDirty = useCallback((dirty: boolean) => {
    if (dirty && !monacoDirtyRef.current) {
      // An older read must stay stale even if a save finishes before it returns.
      documentGenerationRef.current += 1;
    }
    monacoDirtyRef.current = dirty;
  }, []);

  const updateDraftText = useCallback((nextText: string) => {
    draftSavedRef.current = { ...draftSavedRef.current, draftText: nextText };
    setDraftText(nextText);
  }, []);

  const selectedEntryKind = selectedEntry?.kind ?? null;

  const readSelectedFile = useEffectEvent((kind: "external" | "workspace", filePath: string) =>
    kind === "external" ? readHostTextFile(filePath) : readWorkspaceTextFile(filePath),
  );

  useEffect(() => {
    if (!selectedEntryKind || !selectedPath) {
      return;
    }
    const targetEntry =
      selectedEntryKind === "external"
        ? ({ kind: "external", absolutePath: selectedPath } as const)
        : ({ kind: "workspace", relativePath: selectedPath } as const);
    let cancelled = false;
    void readSelectedFile(selectedEntryKind, selectedPath)
      .then((result) => {
        if (cancelled) {
          return;
        }
        const loaded = buildLoadedDocFromReadResult(
          targetEntry,
          selectedPath,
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
            title: pathBasename(selectedPath),
            subtitle: selectedPath,
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [selectedEntryKind, selectedPath, workspaceRoot]);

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
    if (!workspaceContentInvalidationTouchesPath(invalidation, entry.relativePath)) {
      return;
    }

    // Unrelated revisions must leave the in-flight refresh for this file alone.
    documentGenerationRef.current += 1;
    const generation = documentGenerationRef.current;
    const { draftText: currentDraft, savedText: currentSaved } = draftSavedRef.current;
    if (monacoDirtyRef.current || currentDraft !== currentSaved) {
      return;
    }
    const targetPath = entry.relativePath;
    void readWorkspaceFileForInvalidation(targetPath)
      .then((result) => {
        if (monacoDirtyRef.current || documentGenerationRef.current !== generation) {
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
        const image = result.image;
        if (image) {
          // A replacement can have the same path and MIME type. Give its preview a new identity.
          setDoc((prev) =>
            prev?.status === "image" ? { ...prev, mimeType: image.mimeType } : prev,
          );
          return;
        }
        if (result.binary || result.text === latestDraftSaved.draftText) {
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
                title: pathBasename(targetPath),
                subtitle: targetPath,
              },
        );
      })
      .catch(() => {
        // Keep the current buffer when a background reload fails; the next invalidation retries.
      });
  }, [workspaceContentInvalidation?.revision]);

  const onEditorSave = useCallback(
    async (text: string) => {
      if (!selectedEntry) {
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
    setMonacoDirty,
    onEditorSave,
  };
}
