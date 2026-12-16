import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { RefreshCw } from "lucide-react";
import { Button } from "@spiritagent/ui/button";
import { cn } from "@spiritagent/ui/cn";
import type { SpiritDesktopTabPageApi } from "@spiritagent/extension-sdk";
import { toLocalHostUrl } from "../../browser-url.js";
import type { LocalListeningEndpoint } from "../../local-listeners.js";
import { warnBrowserError } from "../lib/browser-errors.js";

export function BrowserNewTabPage({
  page,
  onNavigate,
}: {
  page: SpiritDesktopTabPageApi;
  onNavigate: (url: string) => void;
}) {
  const { t } = useTranslation();
  const [endpoints, setEndpoints] = useState<LocalListeningEndpoint[]>([]);
  const [scanning, setScanning] = useState(true);
  const [scanError, setScanError] = useState<string | null>(null);
  const scanRequestIdRef = useRef(0);

  const addEndpoint = useCallback((item: LocalListeningEndpoint) => {
    setEndpoints((prev) => {
      if (prev.some((entry) => entry.port === item.port)) {
        return prev;
      }
      return [...prev, item].sort((a, b) => a.port - b.port);
    });
  }, []);

  useEffect(() => {
    const requestId = ++scanRequestIdRef.current;
    void page
      .request("listLocalListeners")
      .then((items) => {
        if (scanRequestIdRef.current !== requestId || !Array.isArray(items)) {
          return;
        }
        setScanError(null);
        setEndpoints((prev) => {
          const merged = [...prev];
          for (const item of items as LocalListeningEndpoint[]) {
            if (!merged.some((entry) => entry.port === item.port)) {
              merged.push(item);
            }
          }
          merged.sort((a, b) => a.port - b.port);
          return merged;
        });
      })
      .catch((error: unknown) => {
        const message = warnBrowserError("list local listeners", error);
        if (scanRequestIdRef.current === requestId) {
          setScanError(message);
        }
      })
      .finally(() => {
        if (scanRequestIdRef.current === requestId) {
          setScanning(false);
        }
      });

    const unsubscribe = page.onEvent(({ event, params }) => {
      if (event === "local-listener-found" && params && typeof params === "object") {
        addEndpoint(params as LocalListeningEndpoint);
      } else if (event === "local-listeners-done") {
        setScanning(false);
      }
    });

    return () => {
      scanRequestIdRef.current += 1;
      unsubscribe();
    };
  }, [addEndpoint, page]);

  const handleRefresh = useCallback(() => {
    const requestId = ++scanRequestIdRef.current;
    setEndpoints([]);
    setScanError(null);
    setScanning(true);
    void page
      .request("scanLocalListeners")
      .catch((error: unknown) => {
        const message = warnBrowserError("scan local listeners", error);
        if (scanRequestIdRef.current === requestId) {
          setScanError(message);
        }
      })
      .finally(() => {
        if (scanRequestIdRef.current === requestId) {
          setScanning(false);
        }
      });
  }, [page]);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden p-3">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h3 className="text-sm font-normal text-foreground">{t("ui.newTabTitle")}</h3>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="h-7 gap-1 px-2 text-xs"
          disabled={scanning}
          onClick={handleRefresh}
        >
          <RefreshCw
            className={cn("size-3.5", scanning && "animate-spin")}
            aria-hidden
            strokeWidth={1.75}
          />
          {t("ui.refreshPorts")}
        </Button>
      </div>
      {scanError ? (
        <p role="alert" className="mb-2 text-xs text-destructive">
          {scanError}
        </p>
      ) : null}
      {endpoints.length === 0 && scanning ? (
        <p className="text-muted-foreground">{t("ui.scanningPorts")}</p>
      ) : endpoints.length === 0 && !scanError ? (
        <p className="text-muted-foreground">{t("ui.noLocalPorts")}</p>
      ) : (
        <ul className="min-h-0 flex-1 space-y-1 overflow-y-auto">
          {endpoints.map((item) => {
            const url = item.url ?? toLocalHostUrl(item.port);
            const subtitle = [item.address, item.processName].filter(Boolean).join(" · ");
            const displayTitle = item.title || url;
            const displaySubtitle = item.title ? url : subtitle;
            return (
              <li key={`${item.port}-${url}`}>
                <button
                  type="button"
                  className={cn(
                    "w-full rounded-md border border-border/50 px-2.5 py-2 text-start",
                    "hover:bg-canvas-hover",
                  )}
                  onClick={() => onNavigate(url)}
                >
                  <span className="block truncate font-normal text-foreground">
                    <bdi dir={item.title ? "auto" : "ltr"}>{displayTitle}</bdi>
                  </span>
                  {displaySubtitle ? (
                    <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">
                      <bdi dir="ltr">{displaySubtitle}</bdi>
                    </span>
                  ) : null}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
