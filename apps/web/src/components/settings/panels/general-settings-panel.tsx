import { useTranslation } from "react-i18next";

import { SettingsRow } from "@/components/settings/settings-row";
import type { SettingsViewProps } from "@/components/settings/types";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@spiritagent/ui/select";
import { Switch } from "@spiritagent/ui/switch";
import { DESKTOP_SETTINGS_CARD_SURFACE } from "@/lib/desktop-chrome";
import { desktopShellPlatform, isElectronChrome, isStatusTrayPlatform } from "@/lib/desktop-shell";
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
  const electronHost = isElectronChrome();
  const platform = desktopShellPlatform();
  const trayPlatform = isStatusTrayPlatform(platform) ? platform : undefined;
  return (
    <div
      className={cn(
        DESKTOP_SETTINGS_CARD_SURFACE,
        "divide-y divide-settings-card-divider px-4 sm:px-5",
      )}
    >
      <SettingsRow
        label={t("settings.uiLocale")}
        description={t("settings.uiLocaleDescription")}
        htmlFor="settings-locale"
      >
        <Select
          value={isLanguagePreference(settings.uiLocale) ? settings.uiLocale : SYSTEM_LANGUAGE}
          onValueChange={(value) => {
            void changeLanguage(value).then((committed) => {
              if (committed) {
                void onSavePatch({ uiLocale: value });
              }
            });
          }}
        >
          <SelectTrigger id="settings-locale" className={generalSelectTriggerClassName}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {LANGUAGE_PREFERENCE_OPTIONS.map((lang) => (
              <SelectItem key={lang} value={lang}>
                {t(LOCALE_LABEL_KEYS[lang])}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </SettingsRow>
      {electronHost ? (
        <SettingsRow
          label={t("settings.systemNotifications")}
          description={t("settings.systemNotificationsDescription")}
          htmlFor="settings-system-notifications"
        >
          <div className="flex justify-end">
            <Switch
              id="settings-system-notifications"
              checked={settings.systemNotifications}
              onCheckedChange={(value) => void onSavePatch({ systemNotifications: value === true })}
            />
          </div>
        </SettingsRow>
      ) : null}
      {trayPlatform ? (
        <SettingsRow
          label={t(`settings.trayIcon.${trayPlatform}`)}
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
  );
}
