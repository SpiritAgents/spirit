import { useTranslation } from "react-i18next";

import { isSettingsItemAvailable, settingsItem } from "@/components/settings/settings-items";
import { SettingsRow } from "@/components/settings/settings-row";
import type { SettingsViewProps } from "@/components/settings/types";
import { SelectField } from "@spiritagent/ui/virtual-select";
import { Switch } from "@spiritagent/ui/switch";
import { DESKTOP_SETTINGS_CARD_SURFACE } from "@/lib/desktop-chrome";
import { desktopShellPlatform, isStatusTrayPlatform } from "@/lib/desktop-shell";
import { cn } from "@spiritagent/ui/cn";
import {
  changeLanguage,
  isLanguagePreference,
  LANGUAGE_PREFERENCE_OPTIONS,
  LOCALE_LABEL_KEYS,
  SYSTEM_LANGUAGE,
} from "@/lib/i18n";

const generalSelectTriggerClassName = "w-full sm:w-fit sm:max-w-full";

export function GeneralSettingsPanel({
  settings,
  onSavePatch,
}: Pick<SettingsViewProps, "settings" | "onSavePatch">) {
  const { t } = useTranslation();
  const platform = desktopShellPlatform();
  const trayPlatform = isStatusTrayPlatform(platform) ? platform : undefined;
  return (
    <div className="space-y-6">
      <div
        className={cn(
          DESKTOP_SETTINGS_CARD_SURFACE,
          "divide-y divide-settings-card-divider px-4 sm:px-5",
        )}
      >
        <SettingsRow
          {...settingsItem("uiLocale", t)}
          description={t("settings.uiLocaleDescription")}
          htmlFor="settings-locale"
        >
          <SelectField
            value={isLanguagePreference(settings.uiLocale) ? settings.uiLocale : SYSTEM_LANGUAGE}
            onValueChange={(value) => {
              void changeLanguage(value).then((committed) => {
                if (committed) {
                  void onSavePatch({ uiLocale: value });
                }
              });
            }}
            id="settings-locale"
            className={generalSelectTriggerClassName}
            items={LANGUAGE_PREFERENCE_OPTIONS.map((lang) => ({
              value: lang,
              label: t(LOCALE_LABEL_KEYS[lang]),
            }))}
          />
        </SettingsRow>
        {isSettingsItemAvailable("systemNotifications") ? (
          <SettingsRow
            {...settingsItem("systemNotifications", t)}
            description={t("settings.systemNotificationsDescription")}
            htmlFor="settings-system-notifications"
          >
            <div className="flex justify-end">
              <Switch
                id="settings-system-notifications"
                checked={settings.systemNotifications}
                onCheckedChange={(value) =>
                  void onSavePatch({ systemNotifications: value === true })
                }
              />
            </div>
          </SettingsRow>
        ) : null}
        {trayPlatform ? (
          <SettingsRow
            {...settingsItem("trayIcon", t)}
            description={t(`settings.trayIconDescription.${trayPlatform}`)}
            htmlFor="settings-tray-icon"
          >
            <div className="flex justify-end">
              <Switch
                id="settings-tray-icon"
                checked={settings.trayIcon}
                onCheckedChange={(value) => void onSavePatch({ trayIcon: value === true })}
              />
            </div>
          </SettingsRow>
        ) : null}
      </div>
      <section className="space-y-3">
        <h2 className="text-xs text-muted-foreground">{t("settings.composerSection")}</h2>
        <div className={cn(DESKTOP_SETTINGS_CARD_SURFACE, "px-4 sm:px-5")}>
          <SettingsRow
            {...settingsItem("composerPredictions", t)}
            description={t("settings.composerPredictionsDescription")}
            htmlFor="settings-composer-predictions"
          >
            <Switch
              id="settings-composer-predictions"
              checked={settings.composerPredictions !== false}
              onCheckedChange={(checked) =>
                void onSavePatch({ composerPredictions: checked === true })
              }
            />
          </SettingsRow>
        </div>
      </section>
    </div>
  );
}
