import { useTranslation } from "react-i18next";

import { FontSelect } from "@/components/font-select";
import { settingsItem } from "@/components/settings/settings-items";
import { SettingsRow } from "@/components/settings/settings-row";
import { TranslucencyPreferenceToggles } from "@/components/settings/translucency-preference-toggles";
import type { SettingsViewProps } from "@/components/settings/types";
import { AppearancePreviewPicker } from "@/components/appearance-preview-picker";
import { Toggle } from "@spiritagent/ui/toggle";
import { RovingFocusGroup, RovingFocusItem } from "@spiritagent/ui/roving-focus-group";
import { useReduceMotion } from "@/hooks/useReduceMotion";
import { DESKTOP_SETTINGS_CARD_SURFACE } from "@/lib/desktop-chrome";
import { isNativeTranslucencySupported } from "@/lib/desktop-shell";
import type { ReduceMotionPreference } from "@/lib/reduce-motion";
import type { AppearancePreference } from "@/lib/appearance";
import { cn } from "@spiritagent/ui/cn";

const appearanceSelectTriggerClassName = "w-full sm:w-fit sm:max-w-full";
const appearanceCardClassName = cn(
  DESKTOP_SETTINGS_CARD_SURFACE,
  "divide-y divide-settings-card-divider px-4 sm:px-5",
);

const REDUCE_MOTION_OPTIONS = [
  ["system", "settings.reduceMotionSystem"],
  ["on", "settings.reduceMotionOn"],
  ["off", "settings.reduceMotionOff"],
] as const satisfies ReadonlyArray<readonly [ReduceMotionPreference, string]>;

export function AppearanceSettingsPanel({
  appearance,
  onAppearanceChange,
  font,
  onFontChange,
  settings,
  onSavePatch,
}: Pick<SettingsViewProps, "font" | "onFontChange" | "settings" | "onSavePatch"> & {
  appearance: AppearancePreference;
  onAppearanceChange: (value: AppearancePreference) => void;
}) {
  const { t } = useTranslation();
  const { reduceMotion, setReduceMotion } = useReduceMotion();
  return (
    <div className="space-y-6">
      <div className={appearanceCardClassName}>
        <SettingsRow
          {...settingsItem("appearance", t)}
          description={t("settings.appearanceDescription")}
        >
          <AppearancePreviewPicker
            value={appearance}
            onValueChange={onAppearanceChange}
            size="compact"
            ariaLabel={t("settings.appearance")}
            className="shrink-0 justify-end"
          />
        </SettingsRow>

        <SettingsRow
          {...settingsItem("translucency", t)}
          description={
            isNativeTranslucencySupported()
              ? t("settings.translucencyDescription")
              : t("settings.translucencyUnsupported")
          }
        >
          {isNativeTranslucencySupported() ? (
            <TranslucencyPreferenceToggles
              value={settings.translucency}
              onChange={(value) => void onSavePatch({ translucency: value })}
              ariaLabel={t("settings.translucency")}
            />
          ) : (
            <p className="text-sm text-muted-foreground sm:text-end">—</p>
          )}
        </SettingsRow>
      </div>

      <div className="space-y-3">
        <p className="text-xs text-muted-foreground">{t("settings.motionSection")}</p>
        <div className={appearanceCardClassName}>
          <SettingsRow
            {...settingsItem("reduceMotion", t)}
            description={t("settings.reduceMotionDescription")}
          >
            <RovingFocusGroup
              asChild
              orientation="horizontal"
              loop
              defaultCurrentTabStopId={reduceMotion}
            >
              <div
                className="flex justify-end gap-1"
                role="radiogroup"
                aria-label={t("settings.reduceMotion")}
              >
                {REDUCE_MOTION_OPTIONS.map(([value, labelKey]) => {
                  const label = t(labelKey);
                  return (
                    <RovingFocusItem
                      asChild
                      key={value}
                      tabStopId={value}
                      active={reduceMotion === value}
                    >
                      <Toggle
                        variant="default"
                        pressed={reduceMotion === value}
                        onPressedChange={(pressed) => {
                          if (pressed) {
                            setReduceMotion(value);
                          }
                        }}
                        role="radio"
                        aria-checked={reduceMotion === value}
                        aria-pressed={undefined}
                        aria-label={label}
                      >
                        {label}
                      </Toggle>
                    </RovingFocusItem>
                  );
                })}
              </div>
            </RovingFocusGroup>
          </SettingsRow>
        </div>
      </div>

      <div className="space-y-3">
        <p className="text-xs text-muted-foreground">{t("settings.typographySection")}</p>
        <div className={appearanceCardClassName}>
          <SettingsRow
            {...settingsItem("font", t)}
            description={t("settings.fontDescription")}
            htmlFor="settings-font-select"
          >
            <FontSelect
              id="settings-font-select"
              value={font}
              onValueChange={onFontChange}
              triggerClassName={appearanceSelectTriggerClassName}
            />
          </SettingsRow>
        </div>
      </div>
    </div>
  );
}
