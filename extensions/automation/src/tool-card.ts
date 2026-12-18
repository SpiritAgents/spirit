import type {
  SpiritMcpToolCard,
  SpiritMcpToolCardDetail,
  SpiritMcpToolCardPart,
} from "@spiritagent/extension-sdk";
import {
  FALLBACK_LANGUAGE,
  VALID_LANGUAGES,
  type ValidLanguage,
} from "@spiritagent/i18n/ui-locale";
import { resources } from "./locales.js";

function scheduleDetails(locale: ValidLanguage): SpiritMcpToolCardDetail[] {
  const labels = resources[locale].translation.automations.schedule;
  const kind = "trigger.schedule.kind";
  const time: SpiritMcpToolCardPart[] = [
    { argument: "trigger.schedule.hour", minimumDigits: 2 },
    ":",
    { argument: "trigger.schedule.minute", minimumDigits: 2 },
  ];
  const weekday = {
    argument: "trigger.schedule.weekday",
    labels: [
      labels.weekday0,
      labels.weekday1,
      labels.weekday2,
      labels.weekday3,
      labels.weekday4,
      labels.weekday5,
      labels.weekday6,
    ],
  };
  const weekly = labels.weeklyAt
    .split(/(\{\{(?:weekday|time)\}\})/u)
    .flatMap<SpiritMcpToolCardPart>((part) => {
      if (part === "{{weekday}}") return [weekday];
      if (part === "{{time}}") return time;
      return part ? [part] : [];
    });
  return [
    { when: { argument: kind, equals: "hourly" }, parts: [labels.hourly] },
    { when: { argument: kind, equals: "daily" }, parts: [labels.daily, " ", ...time] },
    { when: { argument: kind, equals: "weekly" }, parts: weekly },
  ];
}

export const automationToolCard: SpiritMcpToolCard = {
  action: "create",
  titleArguments: ["title", "overview"],
  details: scheduleDetails(FALLBACK_LANGUAGE),
  localizedDetails: Object.fromEntries(
    VALID_LANGUAGES.filter((locale) => locale !== FALLBACK_LANGUAGE).map((locale) => [
      locale,
      scheduleDetails(locale),
    ]),
  ),
  resultDetail: "trigger",
};
