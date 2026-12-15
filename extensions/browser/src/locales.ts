import ar from "../locales/ar.json" with { type: "json" };
import de from "../locales/de.json" with { type: "json" };
import enUS from "../locales/en-US.json" with { type: "json" };
import es from "../locales/es.json" with { type: "json" };
import fr from "../locales/fr.json" with { type: "json" };
import ja from "../locales/ja.json" with { type: "json" };
import ko from "../locales/ko.json" with { type: "json" };
import ptBR from "../locales/pt-BR.json" with { type: "json" };
import ru from "../locales/ru.json" with { type: "json" };
import zhHansCN from "../locales/zh-Hans-CN.json" with { type: "json" };
import zhHantTW from "../locales/zh-Hant-TW.json" with { type: "json" };

export const resources = {
  "en-US": { translation: enUS },
  "zh-Hans-CN": { translation: zhHansCN },
  "zh-Hant-TW": { translation: zhHantTW },
  ja: { translation: ja },
  ko: { translation: ko },
  de: { translation: de },
  fr: { translation: fr },
  es: { translation: es },
  "pt-BR": { translation: ptBR },
  ru: { translation: ru },
  ar: { translation: ar },
} as const;

type BrowserLocaleKey = keyof typeof resources;

function resolveBrowserLocale(locale: string | undefined): BrowserLocaleKey {
  const normalized = locale?.trim().replace(/_/g, "-");
  if (!normalized) {
    return "en-US";
  }
  if (Object.hasOwn(resources, normalized)) {
    return normalized as BrowserLocaleKey;
  }
  const lower = normalized.toLowerCase();
  for (const key of Object.keys(resources) as BrowserLocaleKey[]) {
    if (key.toLowerCase() === lower) {
      return key;
    }
  }
  if (
    lower.startsWith("zh-hant") ||
    lower.startsWith("zh-tw") ||
    lower.startsWith("zh-hk") ||
    lower.startsWith("zh-mo")
  ) {
    return "zh-Hant-TW";
  }
  if (lower.startsWith("zh")) {
    return "zh-Hans-CN";
  }
  if (lower === "en" || lower.startsWith("en-")) {
    return "en-US";
  }
  if (lower === "pt" || lower.startsWith("pt-")) {
    return "pt-BR";
  }
  const primary = lower.split("-")[0];
  if (primary && Object.hasOwn(resources, primary)) {
    return primary as BrowserLocaleKey;
  }
  return "en-US";
}

export function formatBrowserUseResourceApproval(
  locale: string | undefined,
  productName: string,
  subject: string,
): string {
  const resolved = resolveBrowserLocale(locale);
  const template = resources[resolved].translation.approval.useResource;
  return template
    .replaceAll("{{product.name}}", () => productName)
    .replaceAll("{{subject}}", () => subject);
}
