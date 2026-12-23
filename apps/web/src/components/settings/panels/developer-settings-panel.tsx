import { useTranslation } from "react-i18next";

import {
  SETTINGS_ROW_ANCHOR_CLASS,
  settingsAnchorProps,
} from "@/components/settings/settings-anchor";
import { settingsItem } from "@/components/settings/settings-items";
import type { SettingsViewProps } from "@/components/settings/types";
import { Button } from "@spiritagent/ui/button";
import { DESKTOP_SETTINGS_CARD_SURFACE } from "@/lib/desktop-chrome";
import { LONG_CONVERSATION_LIST_DEMO_TURN_COUNT } from "@/lib/long-conversation-list-demo";
import { DESKTOP_LIST_ITEM_PRIMARY_CLASS } from "@/lib/desktop-typography";
import { cn } from "@spiritagent/ui/cn";

export function DeveloperSettingsPanel({
  onStartCompactionUiDemo,
  onStartLongConversationListDemo,
  onStartApprovalPreviewDemo,
  onStartToolCardPreviewDemo,
}: Pick<
  SettingsViewProps,
  | "onStartCompactionUiDemo"
  | "onStartLongConversationListDemo"
  | "onStartApprovalPreviewDemo"
  | "onStartToolCardPreviewDemo"
>) {
  const { t } = useTranslation();
  return (
    <div
      className={cn(
        DESKTOP_SETTINGS_CARD_SURFACE,
        "divide-y divide-settings-card-divider px-4 sm:px-5",
      )}
    >
      <div
        {...settingsAnchorProps(settingsItem("compactionDemo", t).anchor)}
        className={cn(
          SETTINGS_ROW_ANCHOR_CLASS,
          "flex flex-col gap-2 py-4 sm:flex-row sm:items-center sm:justify-between",
        )}
      >
        <div className="min-w-0 space-y-1">
          <p className={DESKTOP_LIST_ITEM_PRIMARY_CLASS}>
            {settingsItem("compactionDemo", t).label}
          </p>
          <p className="text-xs leading-5 text-muted-foreground">
            {t("settings.compactionDemoDescription")}
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="shrink-0 self-start sm:self-center"
          disabled={!onStartCompactionUiDemo}
          onClick={() => onStartCompactionUiDemo?.()}
        >
          {t("settings.demoInConversation")}
        </Button>
      </div>
      <div
        {...settingsAnchorProps(settingsItem("longConversationListDemo", t).anchor)}
        className={cn(
          SETTINGS_ROW_ANCHOR_CLASS,
          "flex flex-col gap-2 py-4 sm:flex-row sm:items-center sm:justify-between",
        )}
      >
        <div className="min-w-0 space-y-1">
          <p className={DESKTOP_LIST_ITEM_PRIMARY_CLASS}>
            {settingsItem("longConversationListDemo", t).label}
          </p>
          <p className="text-xs leading-5 text-muted-foreground">
            {t("settings.longConversationListDemoDescription", {
              turnCount: LONG_CONVERSATION_LIST_DEMO_TURN_COUNT,
            })}
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="shrink-0 self-start sm:self-center"
          disabled={!onStartLongConversationListDemo}
          onClick={() => onStartLongConversationListDemo?.()}
        >
          {t("settings.demoInConversation")}
        </Button>
      </div>
      <div
        {...settingsAnchorProps(settingsItem("approvalPreviewDemo", t).anchor)}
        className={cn(
          SETTINGS_ROW_ANCHOR_CLASS,
          "flex flex-col gap-2 py-4 sm:flex-row sm:items-center sm:justify-between",
        )}
      >
        <div className="min-w-0 space-y-1">
          <p className={DESKTOP_LIST_ITEM_PRIMARY_CLASS}>
            {settingsItem("approvalPreviewDemo", t).label}
          </p>
          <p className="text-xs leading-5 text-muted-foreground">
            {t("settings.approvalPreviewDemoDescription")}
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="shrink-0 self-start sm:self-center"
          disabled={!onStartApprovalPreviewDemo}
          onClick={() => onStartApprovalPreviewDemo?.()}
        >
          {t("settings.demoInConversation")}
        </Button>
      </div>
      <div
        {...settingsAnchorProps(settingsItem("toolCardPreviewDemo", t).anchor)}
        className={cn(
          SETTINGS_ROW_ANCHOR_CLASS,
          "flex flex-col gap-2 py-4 sm:flex-row sm:items-center sm:justify-between",
        )}
      >
        <div className="min-w-0 space-y-1">
          <p className={DESKTOP_LIST_ITEM_PRIMARY_CLASS}>
            {settingsItem("toolCardPreviewDemo", t).label}
          </p>
          <p className="text-xs leading-5 text-muted-foreground">
            {t("settings.toolCardPreviewDemoDescription")}
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="shrink-0 self-start sm:self-center"
          disabled={!onStartToolCardPreviewDemo}
          onClick={() => onStartToolCardPreviewDemo?.()}
        >
          {t("settings.demoInConversation")}
        </Button>
      </div>
    </div>
  );
}
