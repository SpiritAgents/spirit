import { modelRefsEqual } from "@spiritagent/ui/model-picker";
import type { ModelRef } from "@spiritagent/api/types";
import type { TranslucencyPreference } from "@spiritagent/api/lib/translucency";

export interface ComparableSettingsFormState {
  activeModel: ModelRef;
  uiLocale: string;
  translucency: TranslucencyPreference;
  composerPredictions?: boolean;
  systemNotifications: boolean;
  trayIcon: boolean;
  onboardingCompleted: boolean;
  webHostEnabled: boolean;
  webHostHost: string;
  webHostPort: number;
  dreamEnabled: boolean;
  dreamDebugMode: boolean;
  lspEnabled: boolean;
  commitAttributionEnabled: boolean;
  prAttributionEnabled: boolean;
  webFetchEnabled: boolean;
}

/**
 * Shallow value equality for `SettingsFormState`. Returning the previous object reference when
 * nothing changed prevents 30Hz streaming snapshot updates from churning every settings consumer.
 */
export function settingsFormStateEqual(
  left: ComparableSettingsFormState,
  right: ComparableSettingsFormState,
): boolean {
  return (
    modelRefsEqual(left.activeModel, right.activeModel) &&
    left.uiLocale === right.uiLocale &&
    left.translucency === right.translucency &&
    left.composerPredictions === right.composerPredictions &&
    left.systemNotifications === right.systemNotifications &&
    left.trayIcon === right.trayIcon &&
    left.onboardingCompleted === right.onboardingCompleted &&
    left.webHostEnabled === right.webHostEnabled &&
    left.webHostHost === right.webHostHost &&
    left.webHostPort === right.webHostPort &&
    left.dreamEnabled === right.dreamEnabled &&
    left.dreamDebugMode === right.dreamDebugMode &&
    left.lspEnabled === right.lspEnabled &&
    left.commitAttributionEnabled === right.commitAttributionEnabled &&
    left.prAttributionEnabled === right.prAttributionEnabled &&
    left.webFetchEnabled === right.webFetchEnabled
  );
}
