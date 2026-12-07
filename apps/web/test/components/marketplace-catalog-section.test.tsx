/** @vitest-environment jsdom */

import "./setup";

import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import i18next from "i18next";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { cjkSpacingPlugin, resources } from "@spiritagent/i18n";

import { MarketplaceCatalogSection } from "@/components/marketplace-catalog-section";
import type { DesktopMarketplaceCatalogEntry } from "@/types";

afterEach(() => {
  cleanup();
});

function makeEntries(names: string[]): DesktopMarketplaceCatalogEntry[] {
  return names.map((displayName, index) => ({
    id: `ext-${index + 1}`,
    displayName,
  })) as DesktopMarketplaceCatalogEntry[];
}

test("see-more summary uses script-aware CJK spacing for Chinese, mixed, and Latin provider names", async () => {
  const localized = i18next.createInstance();
  await localized
    .use(initReactI18next)
    .use(cjkSpacingPlugin)
    .init({
      resources,
      lng: "zh-Hans-CN",
      fallbackLng: "en-US",
      interpolation: { escapeValue: false },
    });

  const cjkHidden = [
    ...Array.from({ length: 6 }, (_, index) => `可见项${index + 1}`),
    "小米",
    "智谱 AI",
    "自定义",
    ...Array.from({ length: 29 }, (_, index) => `更多${index + 1}`),
  ];

  const first = render(
    <I18nextProvider i18n={localized}>
      <MarketplaceCatalogSection
        ariaLabel="提供商"
        title="提供商"
        items={makeEntries(cjkHidden)}
        renderRow={(item) => <div key={item.id}>{item.displayName}</div>}
      />
    </I18nextProvider>,
  );
  expect(first.getByRole("button", { expanded: false }).textContent).toBe(
    "查看小米、智谱 AI、自定义及另外 29 个",
  );
  first.unmount();

  const latinHidden = [
    ...Array.from({ length: 6 }, (_, index) => `Visible ${index + 1}`),
    "OpenAI",
    "Anthropic",
    "Google",
    ...Array.from({ length: 29 }, (_, index) => `More ${index + 1}`),
  ];
  const second = render(
    <I18nextProvider i18n={localized}>
      <MarketplaceCatalogSection
        ariaLabel="提供商"
        title="提供商"
        items={makeEntries(latinHidden)}
        renderRow={(item) => <div key={item.id}>{item.displayName}</div>}
      />
    </I18nextProvider>,
  );
  expect(second.getByRole("button", { expanded: false }).textContent).toBe(
    "查看 OpenAI、Anthropic、Google 及另外 29 个",
  );
});
