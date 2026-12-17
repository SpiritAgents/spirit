/** @vitest-environment jsdom */

import "./setup";

import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { resources } from "@spiritagent/i18n/all-resources";

import { SkillsSettingsPanel } from "@/components/settings/panels/skills-settings-panel";
import i18n, { changeLanguage } from "@/lib/i18n";

const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;

beforeEach(() => {
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(async () => {
  vi.unstubAllGlobals();
  HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
  await act(async () => {
    await changeLanguage("en-US");
  });
});

test("all supported UI locales define the localized UI strings", () => {
  for (const [locale, bundle] of Object.entries(resources)) {
    const t = bundle.translation;
    expect(t.settings.skills.trim().length, `${locale} settings.skills`).toBeGreaterThan(0);
    expect(t.common.beta.trim().length, `${locale} common.beta`).toBeGreaterThan(0);
    expect(t.tool.shellOutput.trim().length, `${locale} tool.shellOutput`).toBeGreaterThan(0);
    expect(
      t.app.resizeSplitIntersection.trim().length,
      `${locale} app.resizeSplitIntersection`,
    ).toBeGreaterThan(0);
  }
});

test("SkillsSettingsPanel heading follows the active locale", async () => {
  render(
    <SkillsSettingsPanel
      snapshot={null}
      skillsBusy={false}
      apiReady={true}
      onCreateSkill={vi.fn(async () => {})}
      onDeleteSkill={vi.fn(async () => {})}
    />,
  );

  expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Skills");

  await act(async () => {
    await changeLanguage("zh-Hans-CN");
  });
  expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
    i18n.getFixedT("zh-Hans-CN")("settings.skills"),
  );
  expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("技能");

  await act(async () => {
    await changeLanguage("ja");
  });
  expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("スキル");
});
