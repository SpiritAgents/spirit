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
