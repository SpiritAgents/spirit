import { useCallback } from "react";
import type { HostApi } from "@/host-api";
import { isLocalFilePath } from "@spiritagent/ui/rendering/markdown-local-image-src";
import i18n from "@/lib/i18n";
import type {
  LinkPreviewDocument,
  LinkPreviewRequest,
  LocalFileComposerRoute,
} from "@spiritagent/api/types";
import { describeError, requireApi } from "./helpers";

export interface UseMediaPreviewRuntimeOptions {
  api: HostApi | null;
  setRuntimeError: (message: string) => void;
}

export function useMediaPreviewRuntime({ api, setRuntimeError }: UseMediaPreviewRuntimeOptions) {
  const pickWorkspaceDirectory = useCallback(async (): Promise<string | null> => {
    if (!api?.pickWorkspaceDirectory) {
      setRuntimeError(i18n.t("error.hostNotSupportPickWorkspace"));
      return null;
    }
    try {
      return await api.pickWorkspaceDirectory();
    } catch (error) {
      setRuntimeError(describeError(error));
      return null;
    }
  }, [api, setRuntimeError]);

  const pickLocalFile = useCallback(async (): Promise<string[] | null> => {
    if (!api?.pickLocalFile) {
      setRuntimeError(i18n.t("error.hostNotSupportPickFile"));
      return null;
    }
    try {
      return await api.pickLocalFile();
    } catch (error) {
      setRuntimeError(describeError(error));
      return null;
    }
  }, [api, setRuntimeError]);

  const classifyLocalFileComposerRoute = useCallback(
    async (absolutePath: string): Promise<LocalFileComposerRoute> => {
      if (!api) {
        return "reference";
      }
      try {
        return await api.classifyLocalFileComposerRoute(absolutePath);
      } catch (error) {
        setRuntimeError(describeError(error));
        return "reference";
      }
    },
    [api, setRuntimeError],
  );

  const getPathForDroppedFile = useCallback(
    (file: File): string | null => {
      if (!api?.getPathForDroppedFile) {
        return null;
      }
      try {
        const path = api.getPathForDroppedFile(file);
        return path.trim() ? path : null;
      } catch {
        return null;
      }
    },
    [api],
  );

  const ingestClipboardImage = useCallback(async (): Promise<string | null> => {
    if (!api?.ingestClipboardImage) {
      return null;
    }
    try {
      return await api.ingestClipboardImage();
    } catch (error) {
      setRuntimeError(describeError(error));
      return null;
    }
  }, [api, setRuntimeError]);

  // A path can be overwritten and a playback grant can expire between reads.
  const readLocalImagePreviewDataUrl = useCallback(
    async (filePath: string): Promise<string | null> => {
      if (!api || !isLocalFilePath(filePath)) return null;
      try {
        return await api.readLocalImagePreviewDataUrl(filePath);
      } catch {
        return null;
      }
    },
    [api],
  );

  const readLocalVideoPreviewUrl = useCallback(
    async (filePath: string): Promise<string | null> => {
      if (!api || !isLocalFilePath(filePath)) return null;
      try {
        return await api.readLocalVideoPreviewUrl(filePath);
      } catch {
        return null;
      }
    },
    [api],
  );

  const saveLocalImageAs = useCallback(
    async (filePath: string): Promise<boolean> => {
      if (!api) {
        setRuntimeError(i18n.t("error.hostNotSupportSaveImage"));
        return false;
      }
      try {
        return await api.saveLocalImageAs(filePath);
      } catch (error) {
        setRuntimeError(describeError(error));
        return false;
      }
    },
    [api, setRuntimeError],
  );

  const openExternalUrl = useCallback(
    async (url: string) => {
      if (api) {
        await api.openExternalUrl({ url });
        return;
      }
      if (typeof window !== "undefined") {
        window.open(url, "_blank", "noopener,noreferrer");
      }
    },
    [api],
  );

  const fetchLinkPreview = useCallback(
    (request: LinkPreviewRequest): Promise<LinkPreviewDocument> => {
      if (!api) {
        return Promise.reject(new Error("Host API is unavailable."));
      }
      return requireApi(api, "Host API is unavailable.").fetchLinkPreview(request);
    },
    [api],
  );

  return {
    pickWorkspaceDirectory,
    pickLocalFile,
    getPathForDroppedFile,
    classifyLocalFileComposerRoute,
    ingestClipboardImage,
    readLocalImagePreviewDataUrl,
    readLocalVideoPreviewUrl,
    saveLocalImageAs,
    openExternalUrl,
    fetchLinkPreview,
  };
}
