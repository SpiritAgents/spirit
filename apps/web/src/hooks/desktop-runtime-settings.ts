import { modelRefsEqual } from "@spiritagent/ui/model-picker";
import type { ModelRef } from "@spiritagent/api/types";
import type { TranslucencyPreference } from "@spiritagent/api/lib/translucency";
import type { DesktopAgentMode } from "@spiritagent/ui/composer";

export interface ComparableSettingsFormState {
  activeModel: ModelRef;
  imageGenerationModel?: ModelRef;
  videoGenerationModel?: ModelRef;
  secondaryLanguageModel?: ModelRef;
  apiBase: string;
  uiLocale: string;
  apiKey: string;
  translucency: TranslucencyPreference;
  systemNotifications: boolean;
  trayIcon: boolean;
  onboardingCompleted: boolean;
  agentMode: DesktopAgentMode;
  webHostEnabled: boolean;
  webHostHost: string;
  webHostPort: number;
  dreamEnabled: boolean;
  dreamDebugMode: boolean;
  lspEnabled: boolean;
  codeCompletionEnabled: boolean;
  commitAttributionEnabled: boolean;
  prAttributionEnabled: boolean;
  webFetchEnabled: boolean;
}

function optionalModelRefsEqual(left: ModelRef | undefined, right: ModelRef | undefined): boolean {
  if (left === right) {
    return true;
  }
  if (!left || !right) {
    return false;
  }
  return modelRefsEqual(left, right);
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
    optionalModelRefsEqual(left.imageGenerationModel, right.imageGenerationModel) &&
    optionalModelRefsEqual(left.videoGenerationModel, right.videoGenerationModel) &&
    optionalModelRefsEqual(left.secondaryLanguageModel, right.secondaryLanguageModel) &&
    left.apiBase === right.apiBase &&
    left.uiLocale === right.uiLocale &&
    left.apiKey === right.apiKey &&
    left.translucency === right.translucency &&
    left.systemNotifications === right.systemNotifications &&
    left.trayIcon === right.trayIcon &&
    left.onboardingCompleted === right.onboardingCompleted &&
    left.agentMode === right.agentMode &&
    left.webHostEnabled === right.webHostEnabled &&
    left.webHostHost === right.webHostHost &&
    left.webHostPort === right.webHostPort &&
    left.dreamEnabled === right.dreamEnabled &&
    left.dreamDebugMode === right.dreamDebugMode &&
    left.lspEnabled === right.lspEnabled &&
    left.codeCompletionEnabled === right.codeCompletionEnabled &&
    left.commitAttributionEnabled === right.commitAttributionEnabled &&
    left.prAttributionEnabled === right.prAttributionEnabled &&
    left.webFetchEnabled === right.webFetchEnabled
  );
}
