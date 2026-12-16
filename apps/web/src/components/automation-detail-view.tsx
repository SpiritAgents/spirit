import { ChevronRight } from "@spiritagent/icons/chevron-right";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { AutomationHistoryTable } from "@/components/automation-history-table";
import { AutomationSettingsPanel } from "@/components/automation-settings-panel";
import type { AutomationTriggerRuntime } from "@/components/automation-trigger-menu";
import type {
  ModelPickerModelProfile,
  ProviderEntryMeta,
  ProviderPickerCatalogRow,
} from "@spiritagent/ui/model-picker";
import type {
  DesktopAutomationDetail,
  DesktopSnapshot,
  DesktopUpdateAutomationRequest,
} from "@spiritagent/api/types";
import { FONT_WEIGHT_MEDIUM } from "@/lib/desktop-typography";
import {
  CONVERSATION_GUTTER_X,
  CONVERSATION_MESSAGE_LIST_MAX_W,
} from "@/lib/conversation-layout-constants";
import { cn } from "@spiritagent/ui/cn";
import { RovingFocusGroup, RovingFocusItem } from "@spiritagent/ui/roving-focus-group";

type AutomationDetailViewProps = {
  automationId: string;
  snapshot: DesktopSnapshot | null;
  pickerModels?: readonly ModelPickerModelProfile[];
  pickerModelsLoaded?: boolean;
  pickerProviders?: readonly ProviderEntryMeta[];
  pickerProviderCatalog?: readonly ProviderPickerCatalogRow[];
  onBack(): void;
  onOpenSession(sessionId: string): void;
  getAutomation(automationId: string): Promise<DesktopAutomationDetail | undefined>;
  updateAutomation(automationId: string, patch: DesktopUpdateAutomationRequest): Promise<void>;
  onAddWorkspace?(): void | Promise<void>;
  settingsDisabled?: boolean;

  triggerRuntime: AutomationTriggerRuntime;
};

type AutomationDetailTab = "history" | "settings";

const AUTOMATION_DETAIL_TABS: ReadonlyArray<{
  id: AutomationDetailTab;
  labelKey: "automations.tabHistory" | "automations.tabSettings";
}> = [
  { id: "history", labelKey: "automations.tabHistory" },
  { id: "settings", labelKey: "automations.tabSettings" },
];

function AutomationDetailTabs({
  activeTab,
  onTabChange,
  children,
}: {
  activeTab: AutomationDetailTab;
  onTabChange(tab: AutomationDetailTab): void;
  children: ReactNode;
}) {
  const { t } = useTranslation();

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-y-4">
      <RovingFocusGroup asChild orientation="horizontal" loop defaultCurrentTabStopId={activeTab}>
        <div
          className="flex flex-wrap gap-1 pt-0.5"
          role="tablist"
          aria-label={t("automations.detailTabsAria")}
        >
          {AUTOMATION_DETAIL_TABS.map(({ id, labelKey }) => (
            <RovingFocusItem asChild key={id} tabStopId={id} active={activeTab === id}>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === id}
                className={cn(
                  "rounded-md px-3 py-2 text-sm",
                  activeTab === id
                    ? "font-normal text-foreground underline decoration-foreground/80 underline-offset-[10px]"
                    : "text-muted-foreground hover:bg-canvas-hover hover:text-chrome-emphasis",
                )}
                onClick={() => onTabChange(id)}
              >
                {t(labelKey)}
              </button>
            </RovingFocusItem>
          ))}
        </div>
      </RovingFocusGroup>
      {children}
    </div>
  );
}

export function AutomationDetailView({
  automationId,
  snapshot,
  pickerModels,
  pickerModelsLoaded,
  pickerProviders,
  pickerProviderCatalog,
  onBack,
  onOpenSession,
  getAutomation,
  updateAutomation,
  onAddWorkspace,
  settingsDisabled,

  triggerRuntime,
}: AutomationDetailViewProps) {
  const { t } = useTranslation();
  const [activeTab, setActiveTab] = useState<AutomationDetailTab>("history");
  const [detailState, setDetailState] = useState<{
    automationId: string;
    detail: DesktopAutomationDetail | undefined;
  }>();
  const [loadingState, setLoadingState] = useState<{
    automationId: string;
    loading: boolean;
  }>({ automationId, loading: true });
  const requestIdRef = useRef(0);
  const loadedAutomationIdRef = useRef<string | null>(null);
  const activeAutomationIdRef = useRef(automationId);
  const latestRefreshRef = useRef<{
    automationId: string;
    requestId: number;
    promise: Promise<void>;
  } | null>(null);

  useLayoutEffect(() => {
    activeAutomationIdRef.current = automationId;
  }, [automationId]);
  const [previousAutomationId, setPreviousAutomationId] = useState(automationId);
  if (previousAutomationId !== automationId) {
    setPreviousAutomationId(automationId);
    setActiveTab("history");
  }

  const listFallback = snapshot?.automationsList.find((item) => item.id === automationId);
  const listEntryVersionKey = listFallback
    ? `${listFallback.updatedAtUnixMs}:${listFallback.lastRunAtUnixMs ?? ""}:${listFallback.enabled}:${listFallback.title}:${listFallback.scheduleLabel}:${listFallback.triggerError ?? ""}`
    : "";

  const refresh = useCallback(
    async (options?: { silent?: boolean; rethrow?: boolean }) => {
      const requestId = ++requestIdRef.current;
      const targetAutomationId = automationId;
      const silent = options?.silent === true;
      const rethrow = options?.rethrow === true;
      if (!silent) {
        setLoadingState({ automationId: targetAutomationId, loading: true });
      }
      const run = (async () => {
        try {
          const next = await getAutomation(targetAutomationId);
          if (requestId === requestIdRef.current) {
            loadedAutomationIdRef.current = targetAutomationId;
            setDetailState({ automationId: targetAutomationId, detail: next });
            return;
          }
        } catch (error) {
          if (requestId === requestIdRef.current) {
            throw error;
          }
        } finally {
          if (requestId === requestIdRef.current) {
            setLoadingState((current) =>
              current.automationId === targetAutomationId && !current.loading
                ? current
                : { automationId: targetAutomationId, loading: false },
            );
          }
        }

        let awaitedRequestId = requestId;
        while (activeAutomationIdRef.current === targetAutomationId) {
          const latest = latestRefreshRef.current;
          if (
            !latest ||
            latest.automationId !== targetAutomationId ||
            latest.requestId <= awaitedRequestId
          ) {
            break;
          }
          awaitedRequestId = latest.requestId;
          await latest.promise;
        }
      })();

      latestRefreshRef.current = {
        automationId: targetAutomationId,
        requestId,
        promise: run,
      };

      if (!rethrow) {
        await run.catch(() => {
          // Keep current detail state on transient fetch errors; loading still settles in finally.
        });
        return;
      }
      await run;
    },
    [automationId, getAutomation],
  );

  useEffect(() => {
    const hasListDefinition = listEntryVersionKey.length > 0;
    const silent = loadedAutomationIdRef.current === automationId && hasListDefinition;
    void refresh({ silent });
    return () => {
      requestIdRef.current += 1;
    };
  }, [automationId, listEntryVersionKey, refresh]);

  const detail = detailState?.automationId === automationId ? detailState.detail : undefined;
  const loading = loadingState.automationId === automationId ? loadingState.loading : true;
  const definition = detail?.definition;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* Shares the conversation message list's max width and gutter: full width up to
          the cap, then proportional side margins on narrower windows. */}
      <div
        className={cn(
          "relative mx-auto flex w-full min-h-0 flex-1 flex-col py-8",
          CONVERSATION_GUTTER_X,
          CONVERSATION_MESSAGE_LIST_MAX_W,
        )}
      >
        <div className="flex min-h-0 flex-1 flex-col gap-y-4">
          <nav className="flex flex-wrap items-center gap-1 text-sm">
            <button
              type="button"
              onClick={onBack}
              className="font-normal text-muted-foreground transition-colors hover:text-chrome-emphasis"
            >
              {t("automations.detailBack")}
            </button>
            <ChevronRight
              className="size-3.5 text-muted-foreground/70 rtl:scale-x-[-1]"
              aria-hidden
              strokeWidth={1.75}
            />
            <span className={cn(FONT_WEIGHT_MEDIUM, "text-foreground")}>
              {definition?.title ?? listFallback?.title ?? automationId}
            </span>
          </nav>

          <AutomationDetailTabs activeTab={activeTab} onTabChange={setActiveTab}>
            {activeTab === "history" ? (
              <div className={cn("flex min-h-0 flex-1", loading && "opacity-70")}>
                <AutomationHistoryTable runs={detail?.runs ?? []} onOpenSession={onOpenSession} />
              </div>
            ) : null}
            {activeTab === "settings" ? (
              <AutomationSettingsPanel
                key={automationId}
                automationId={automationId}
                definition={definition}
                snapshot={snapshot}
                pickerModels={pickerModels}
                pickerModelsLoaded={pickerModelsLoaded}
                pickerProviders={pickerProviders}
                pickerProviderCatalog={pickerProviderCatalog}
                disabled={settingsDisabled}

                onAddWorkspace={onAddWorkspace}
                triggerRuntime={triggerRuntime}
                onSave={async (patch) => {
                  await updateAutomation(automationId, patch);
                  await refresh({ silent: true, rethrow: true });
                }}
              />
            ) : null}
          </AutomationDetailTabs>
        </div>
      </div>
    </div>
  );
}
