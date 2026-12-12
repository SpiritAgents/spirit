/** @vitest-environment jsdom */

import { describe, expect, it } from "vitest";

import type { SettingsFormState } from "@/components/settings/types";
import { updateConfigFromSettingsForm } from "@/hooks/desktop-runtime/helpers";
import { settingsFormStateEqual } from "@/hooks/desktop-runtime-settings";

function makeSettingsForm(overrides: Partial<SettingsFormState> = {}): SettingsFormState {
  return {
    activeModel: { providerId: "demo", name: "model-1" },
    imageGenerationModel: undefined,
    videoGenerationModel: undefined,
    secondaryLanguageModel: undefined,
    uiLocale: "en-US",
    translucency: "sidebar",
    systemNotifications: true,
    trayIcon: true,
    onboardingCompleted: true,
    agentMode: "agent",
    webHostEnabled: false,
    webHostHost: "127.0.0.1",
    webHostPort: 7788,
    dreamEnabled: false,
    dreamDebugMode: false,
    lspEnabled: true,
    codeCompletionEnabled: true,
    commitAttributionEnabled: true,
    prAttributionEnabled: true,
    webFetchEnabled: true,
    ...overrides,
  };
}

describe("general settings form state and UpdateConfigRequest", () => {
  it("builds UpdateConfigRequest without legacy apiBase or apiKey fields", () => {
    const form = makeSettingsForm({ uiLocale: "zh-Hans-CN" });
    const req = updateConfigFromSettingsForm(form, {
      enabled: false,
      host: "127.0.0.1",
      port: 7788,
    });

    expect(req.activeModel).toEqual({ providerId: "demo", name: "model-1" });
    expect(req.uiLocale).toBe("zh-Hans-CN");
    expect("apiBase" in req).toBe(false);
    expect("apiKey" in req).toBe(false);
  });

  it("compares SettingsFormState cleanly without legacy apiBase or apiKey", () => {
    const left = makeSettingsForm();
    const same = makeSettingsForm();
    const diff = makeSettingsForm({ uiLocale: "fr" });

    expect(settingsFormStateEqual(left, same)).toBe(true);
    expect(settingsFormStateEqual(left, diff)).toBe(false);
  });
});
