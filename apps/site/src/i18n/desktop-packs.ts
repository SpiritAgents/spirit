import desktopAr from "../../../../packages/i18n/src/locales/ar.json";
import desktopDe from "../../../../packages/i18n/src/locales/de.json";
import desktopEnUS from "../../../../packages/i18n/src/locales/en-US.json";
import desktopEs from "../../../../packages/i18n/src/locales/es.json";
import desktopFr from "../../../../packages/i18n/src/locales/fr.json";
import desktopJa from "../../../../packages/i18n/src/locales/ja.json";
import desktopKo from "../../../../packages/i18n/src/locales/ko.json";
import desktopPtBR from "../../../../packages/i18n/src/locales/pt-BR.json";
import desktopRu from "../../../../packages/i18n/src/locales/ru.json";
import desktopZhHansCN from "../../../../packages/i18n/src/locales/zh-Hans-CN.json";
import desktopZhHantTW from "../../../../packages/i18n/src/locales/zh-Hant-TW.json";

const DESKTOP_PACKS = {
  "en-US": desktopEnUS,
  "zh-Hans-CN": desktopZhHansCN,
  "zh-Hant-TW": desktopZhHantTW,
  ja: desktopJa,
  ko: desktopKo,
  de: desktopDe,
  fr: desktopFr,
  es: desktopEs,
  "pt-BR": desktopPtBR,
  ru: desktopRu,
  ar: desktopAr,
} as const;

export function getDesktopPack(locale: string): Record<string, unknown> {
  if (locale in DESKTOP_PACKS) {
    return DESKTOP_PACKS[locale as keyof typeof DESKTOP_PACKS] as Record<string, unknown>;
  }
  return desktopEnUS as Record<string, unknown>;
}
