import de from "./cli-locales/de.json" with { type: "json" };
import enUS from "./cli-locales/en-US.json" with { type: "json" };
import es from "./cli-locales/es.json" with { type: "json" };
import fr from "./cli-locales/fr.json" with { type: "json" };
import ja from "./cli-locales/ja.json" with { type: "json" };
import ko from "./cli-locales/ko.json" with { type: "json" };
import ptBR from "./cli-locales/pt-BR.json" with { type: "json" };
import ru from "./cli-locales/ru.json" with { type: "json" };
import zhHansCN from "./cli-locales/zh-Hans-CN.json" with { type: "json" };
import zhHantTW from "./cli-locales/zh-Hant-TW.json" with { type: "json" };

export const cliResources = {
  "en-US": enUS,
  "zh-Hans-CN": zhHansCN,
  "zh-Hant-TW": zhHantTW,
  ja,
  ko,
  de,
  fr,
  es,
  "pt-BR": ptBR,
  ru,
} as const;
