import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

import type {
  RequestExtensionUiGrantRequest,
  RequestExtensionUiGrantResponse,
} from "@spiritagent/api/types";

export type ExtensionUiGrantRequester = (
  request: RequestExtensionUiGrantRequest,
) => Promise<RequestExtensionUiGrantResponse>;

interface ExtensionUiGrantContextValue {
  requestGrant: ExtensionUiGrantRequester;
  getCachedIconGrant: (extensionId: string, iconPath: string) => Promise<string>;
}

const ExtensionUiGrantContext = createContext<ExtensionUiGrantContextValue | null>(null);

export function ExtensionUiGrantProvider({
  requestGrant,
  children,
}: {
  requestGrant?: ExtensionUiGrantRequester;
  children: ReactNode;
}) {
  const value = useMemo<ExtensionUiGrantContextValue | null>(() => {
    if (!requestGrant) {
      return null;
    }
    const iconGrantCache = new Map<string, Promise<string>>();
    return {
      requestGrant,
      getCachedIconGrant: (extensionId: string, iconPath: string) => {
        const key = `${extensionId}\u0000${iconPath}`;
        const existing = iconGrantCache.get(key);
        if (existing) {
          return existing;
        }
        const pending = requestGrant({
          kind: "tab-icon",
          extensionId,
          iconPath,
        })
          .then((result) => result.url)
          .catch((error) => {
            iconGrantCache.delete(key);
            throw error;
          });
        iconGrantCache.set(key, pending);
        return pending;
      },
    };
  }, [requestGrant]);

  return (
    <ExtensionUiGrantContext.Provider value={value}>{children}</ExtensionUiGrantContext.Provider>
  );
}

export function useExtensionUiGrant(): ExtensionUiGrantRequester | undefined {
  return useContext(ExtensionUiGrantContext)?.requestGrant;
}

/**
 * Resolves a packaged extension icon URL: returns the static `spirit://extension-ui/...`
 * URL synchronously on Electron, or requests a cached scoped grant URL on Web Host.
 */
export function useResolvedExtensionIconUrl(
  extensionId: string,
  iconPath: string | undefined,
  fallbackUrl: string | undefined,
): string | undefined {
  const ctx = useContext(ExtensionUiGrantContext);
  const [resolved, setResolved] = useState<{ key: string; url: string } | null>(null);
  const cacheKey = iconPath ? `${extensionId}\u0000${iconPath}` : "";

  useEffect(() => {
    if (!ctx || !iconPath) {
      return;
    }
    let cancelled = false;
    void ctx
      .getCachedIconGrant(extensionId, iconPath)
      .then((url) => {
        if (!cancelled) {
          setResolved({ key: cacheKey, url });
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [cacheKey, ctx, extensionId, iconPath]);

  if (!iconPath) {
    return fallbackUrl;
  }
  if (!ctx) {
    return fallbackUrl;
  }
  return resolved?.key === cacheKey ? resolved.url : undefined;
}
