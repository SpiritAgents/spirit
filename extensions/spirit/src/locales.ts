import type { SpiritWorkspaceTarget } from "@spiritagent/extension-sdk";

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
  ar,
} as const;

export type SpiritLocaleKey = keyof typeof resources;

export function resolveSpiritLocale(locale: string | undefined): SpiritLocaleKey {
  const normalized = locale?.trim().replace(/_/g, "-");
  if (!normalized) {
    return "en-US";
  }
  if (Object.hasOwn(resources, normalized)) {
    return normalized as SpiritLocaleKey;
  }
  const lower = normalized.toLowerCase();
  for (const key of Object.keys(resources) as SpiritLocaleKey[]) {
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
    return primary as SpiritLocaleKey;
  }
  return "en-US";
}

const WINDOWS_DRIVE_ROOT_PATTERN = /^[a-zA-Z]:\/+$/u;

export function deriveWorkspaceDisplayName(workspaceRoot: string): string {
  const trimmed = workspaceRoot.trim();
  if (!trimmed) {
    return "";
  }
  const slashesNormalized = trimmed.replace(/\\/gu, "/");
  if (/^\/+$/u.test(slashesNormalized)) {
    return "/";
  }
  if (WINDOWS_DRIVE_ROOT_PATTERN.test(slashesNormalized)) {
    return `${slashesNormalized.slice(0, 2)}/`;
  }
  const withoutTrailingSlashes = slashesNormalized.replace(/\/+$/u, "");
  const lastSlash = withoutTrailingSlashes.lastIndexOf("/");
  return lastSlash >= 0
    ? withoutTrailingSlashes.slice(lastSlash + 1) || withoutTrailingSlashes
    : withoutTrailingSlashes;
}

export function formatMoveWorkspaceApproval(
  locale: string | undefined,
  productName: string,
  target: SpiritWorkspaceTarget,
): string {
  const resolved = resolveSpiritLocale(locale);
  const approval = resources[resolved].approval;
  if (target.kind === "none") {
    return approval.moveWorkspaceNone.title.replaceAll("{{product.name}}", () => productName);
  }
  const workspaceDisplayName = deriveWorkspaceDisplayName(target.workspaceRoot);
  return approval.moveWorkspace.title
    .replaceAll("{{product.name}}", () => productName)
    .replaceAll("{{workspace}}", () => workspaceDisplayName);
}
