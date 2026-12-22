import { useTranslation } from "react-i18next";

import type { SettingsFormState } from "@/components/settings/types";
import { AppearancePreviewPicker } from "@/components/appearance-preview-picker";
import { TranslucencyPreferenceToggles } from "@/components/settings/translucency-preference-toggles";
import { SelectField } from "@spiritagent/ui/virtual-select";
import { isNativeTranslucencySupported } from "@/lib/desktop-shell";
import { DESKTOP_SETTINGS_LABEL_CLASS } from "@/lib/desktop-typography";
import {
  changeLanguage,
  isLanguagePreference,
  LANGUAGE_PREFERENCE_OPTIONS,
  LOCALE_LABEL_KEYS,
  SYSTEM_LANGUAGE,
} from "@/lib/i18n";
import type { AppearancePreference } from "@/lib/appearance";

type OnboardingAppearanceControlsProps = {
  appearance: AppearancePreference;
  onAppearanceChange: (value: AppearancePreference) => void;
  settings: SettingsFormState;
  onSavePatch: (patch: Partial<SettingsFormState>) => Promise<boolean | void>;
};

export function OnboardingAppearanceControls({
  appearance,
  onAppearanceChange,
  settings,
  onSavePatch,
}: OnboardingAppearanceControlsProps) {
  const { t } = useTranslation();

  return (
    <div className="flex w-full max-w-md flex-col gap-7">
      <AppearancePreviewPicker
        value={appearance}
        onValueChange={onAppearanceChange}
        ariaLabel={t("settings.appearance")}
        className="justify-center"
      />

      {isNativeTranslucencySupported() ? (
        <div className="flex items-center justify-between gap-4">
          <p className={DESKTOP_SETTINGS_LABEL_CLASS}>{t("settings.translucency")}</p>
          <TranslucencyPreferenceToggles
            value={settings.translucency}
            onChange={(value) => void onSavePatch({ translucency: value })}
            ariaLabel={t("settings.translucency")}
          />
        </div>
      ) : null}

      <div className="flex items-center justify-between gap-4">
        <label htmlFor="onboarding-locale" className={DESKTOP_SETTINGS_LABEL_CLASS}>
          {t("settings.uiLocale")}
        </label>
        <SelectField
          value={isLanguagePreference(settings.uiLocale) ? settings.uiLocale : SYSTEM_LANGUAGE}
          onValueChange={(value) => {
            void changeLanguage(value).then((committed) => {
              if (committed) {
                void onSavePatch({ uiLocale: value });
              }
            });
          }}
          id="onboarding-locale"
          className="w-44"
          items={LANGUAGE_PREFERENCE_OPTIONS.map((lang) => ({
            value: lang,
            label: t(LOCALE_LABEL_KEYS[lang]),
          }))}
        />
      </div>
    </div>
  );
}
