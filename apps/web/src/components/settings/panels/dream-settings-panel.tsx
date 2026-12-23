import { Suspense, lazy, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

const DreamGraphCard = lazy(() =>
  import("@/components/dream-graph-card").then((mod) => ({ default: mod.DreamGraphCard })),
);
import { formatSettingsTime } from "@/components/settings/formatters";
import {
  SETTINGS_ROW_ANCHOR_CLASS,
  settingsAnchorProps,
} from "@/components/settings/settings-anchor";
import { settingsItem } from "@/components/settings/settings-items";
import { SettingsRow } from "@/components/settings/settings-row";
import type { SettingsViewProps } from "@/components/settings/types";
import { Switch } from "@spiritagent/ui/switch";
import i18n from "@/lib/i18n";
import { DESKTOP_SETTINGS_CARD_SURFACE } from "@/lib/desktop-chrome";
import { cn } from "@spiritagent/ui/cn";
import type { DesktopDreamOverviewItem, DesktopSnapshot } from "@spiritagent/api/types";
import { DESKTOP_LIST_ITEM_PRIMARY_CLASS, FONT_WEIGHT_NORMAL } from "@/lib/desktop-typography";

function dreamCollectorStateLabel(state: DesktopSnapshot["dreams"]["collector"]["state"]): string {
  switch (state) {
    case "disabled":
      return i18n.t("settings.dreamDisabled");
    case "missing-model":
      return i18n.t("settings.dreamMissingModel");
    case "running":
      return i18n.t("settings.dreamCollecting");
    case "backoff":
      return i18n.t("settings.dreamBackoff");
    case "error":
      return i18n.t("settings.dreamError");
    default:
      return i18n.t("settings.dreamIdle");
  }
}

export function DreamSettingsPanel({
  settings,
  snapshot,
  onSavePatch,
  onListDreamsOverview,
}: Pick<SettingsViewProps, "settings" | "snapshot" | "onSavePatch" | "onListDreamsOverview">) {
  const { t } = useTranslation();
  const collector = snapshot?.dreams.collector;
  const disabled = !settings.dreamEnabled;
  const collectorItem = settingsItem("dreamCollectorStatus", t);
  const dreamsRequestKey = JSON.stringify([
    snapshot?.workspaceRoot,
    snapshot?.git.branch,
    snapshot?.dreams.collector.processedCount,
    snapshot?.dreams.collector.lastSuccessAtUnixMs,
  ]);
  const [dreamResult, setDreamResult] = useState<{
    key: string;
    items: DesktopDreamOverviewItem[];
  } | null>(null);
  const dreamsLoading = dreamResult?.key !== dreamsRequestKey;
  const dreamItems = dreamResult?.key === dreamsRequestKey ? dreamResult.items : [];

  useEffect(() => {
    let cancelled = false;

    const loadDreams = async () => {
      try {
        const items = await onListDreamsOverview();
        if (!cancelled) {
          setDreamResult({ key: dreamsRequestKey, items });
        }
      } catch {
        if (!cancelled) {
          setDreamResult({ key: dreamsRequestKey, items: [] });
        }
      }
    };

    void loadDreams();
    return () => {
      cancelled = true;
    };
  }, [onListDreamsOverview, dreamsRequestKey]);

  return (
    <div className="space-y-6">
      <Suspense fallback={null}>
        <DreamGraphCard
          items={dreamItems}
          loading={dreamsLoading}
          workspaceRoot={snapshot?.workspaceRoot}
          gitBranch={snapshot?.git.branch}
          collectorState={collector?.state ?? "disabled"}
          dreamEnabled={settings.dreamEnabled}
          debugMode={settings.dreamDebugMode}
        />
      </Suspense>

      <div
        className={cn(
          DESKTOP_SETTINGS_CARD_SURFACE,
          "divide-y divide-settings-card-divider px-4 sm:px-5",
        )}
      >
        <SettingsRow
          {...settingsItem("dreams", t)}
          description={t("settings.dreamDescription")}
          htmlFor="settings-dream-enabled"
        >
          <div className="flex justify-end">
            <Switch
              id="settings-dream-enabled"
              checked={settings.dreamEnabled}
              onCheckedChange={(value) => void onSavePatch({ dreamEnabled: value === true })}
            />
          </div>
        </SettingsRow>

        <SettingsRow
          {...settingsItem("dreamDebugMode", t)}
          description={t("settings.debugModeDescription")}
          htmlFor="settings-dream-debug"
        >
          <div className="flex justify-end">
            <Switch
              id="settings-dream-debug"
              checked={settings.dreamDebugMode}
              disabled={disabled}
              onCheckedChange={(value) => void onSavePatch({ dreamDebugMode: value === true })}
            />
          </div>
        </SettingsRow>

        <div
          {...settingsAnchorProps(collectorItem.anchor)}
          className={cn(SETTINGS_ROW_ANCHOR_CLASS, "py-4")}
        >
          <p className={DESKTOP_LIST_ITEM_PRIMARY_CLASS}>{collectorItem.label}</p>
          <div className="mt-2 grid gap-1 text-sm text-muted-foreground sm:text-end">
            <p>
              {t("settings.status")}
              <span className={cn(FONT_WEIGHT_NORMAL, "text-foreground")}>
                {dreamCollectorStateLabel(collector?.state ?? "disabled")}
              </span>
            </p>
            <p>
              {t("settings.pendingProcessed", {
                pending: collector?.pendingCount ?? 0,
                processed: collector?.processedCount ?? 0,
              })}
            </p>
            <p>
              {t("settings.lastRun")}
              {formatSettingsTime(collector?.lastRunAtUnixMs)}
            </p>
            <p>
              {t("settings.lastSuccess")}
              {formatSettingsTime(collector?.lastSuccessAtUnixMs)}
            </p>
            {collector?.backoffUntilUnixMs ? (
              <p>
                {t("settings.backoffUntil")}
                {formatSettingsTime(collector.backoffUntilUnixMs)}
              </p>
            ) : null}
            {collector?.lastError ? (
              <p className="break-words text-destructive">{collector.lastError}</p>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
