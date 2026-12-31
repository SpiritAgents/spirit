import type { AppLocale } from "@/i18n/config";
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

const DESKTOP_PACKS: Record<AppLocale, Record<string, unknown>> = {
  "en-US": desktopEnUS as Record<string, unknown>,
  "zh-Hans-CN": desktopZhHansCN as Record<string, unknown>,
  "zh-Hant-TW": desktopZhHantTW as Record<string, unknown>,
  ja: desktopJa as Record<string, unknown>,
  ko: desktopKo as Record<string, unknown>,
  de: desktopDe as Record<string, unknown>,
  fr: desktopFr as Record<string, unknown>,
  es: desktopEs as Record<string, unknown>,
  "pt-BR": desktopPtBR as Record<string, unknown>,
  ru: desktopRu as Record<string, unknown>,
  ar: desktopAr as Record<string, unknown>,
};

const PLURAL_SUFFIXES = ["_zero", "_one", "_two", "_few", "_many", "_other"] as const;

/**
 * Exact desktop i18n keys used by the site's interactive desktop preview and
 * `@spiritagent/ui` composer / model-picker labels (excluding keys already
 * covered by `MESSAGE_PATHS` in `desktop-i18n-map.ts`).
 */
const DESKTOP_PREVIEW_EXACT_KEYS = [
  "common.seeMore",
  "threadSidebar.threadBlocked",
  "threadSidebar.threadCompleted",
  "threadSidebar.threadActions",
  "threadSidebar.workspaceActions",
  "threadSidebar.deleteThread",
  "threadSidebar.cannotDeleteBusyThread",
  "threadSidebar.deleteThreadConfirmTitle",
  "threadSidebar.deleteThreadConfirmDescription",
  "threadSidebar.removeWorkspaceConfirmTitle",
  "threadSidebar.removeWorkspaceConfirmDescription",
  "threadSidebar.noWorkspaceThreads",
  "threadSidebar.extensionSettings",
  "composer.selectBranch",
  "composer.selectWorkLocation",
  "composer.workLocationLocal",
  "composer.workLocationNewWorktree",
  "composer.workLocationWorktrees",
  "composer.searchWorktrees",
  "composer.selectApprovalLevel",
  "composer.approvalDefault",
  "composer.approvalBypass",
  "composer.placeholderEmptySession",
  "composer.placeholderContinueSession",
  "composer.sendEnterKey",
  "composer.addContext",
  "composer.files",
  "composer.mentions",
  "composer.commandGroup",
  "settings.skills",
  "common.threads",
  "composer.atReference.back",
  "slash.exportSession",
  "slash.compact",
  "slash.fork",
  "slash.sideChat",
  "composer.removeAttachment",
  "error.noBranch",
  "common.actions",
  "common.back",
  "common.running",
  "common.cancel",
  "common.delete",
  "common.remove",
  "common.close",
  "app.goBack",
  "app.goForward",
  "app.noWorkspace",
  "app.searchModels",
  "app.doodle.doSomethingIn",
  "app.doodle.letsBuild",
  "app.viewLargeImage",
  "app.closeImagePreview",
  "app.copyImage",
  "app.imageCopied",
  "app.downloadImage",
  "app.modelPickerThinking",
  "app.modelPickerNotThinking",
  "app.modelPickerThinkingRequiredForEffort",
  "app.modelPickerEffort",
  "app.modelPickerMode",
  "app.modelPickerReasoningModeStandard",
  "app.modelPickerReasoningModePro",
  "app.modelPickerServiceTier",
  "app.modelPickerServiceTierInputLimit",
  "app.modelPickerKnobOutOfRange",
  "settings.unknownCapabilities",
  "settings.modelUnavailableHint",
  "tool.subagent",
  "titleBar.quit",
  "titleBar.undo",
  "titleBar.redo",
  "titleBar.cut",
  "titleBar.copy",
  "titleBar.paste",
  "titleBar.selectAll",
  "titleBar.reload",
  "titleBar.forceReload",
  "titleBar.devTools",
  "titleBar.toggleFullscreen",
  "titleBar.about",
] as const;

const DESKTOP_PREVIEW_KEY_PREFIXES = [
  "app.modelPickerEffortValues.",
  "app.modelPickerServiceTierValues.",
  "settings.capability",
  "settings.modelDetail",
] as const;

function getByPath(object: unknown, path: string): string | undefined {
  const value = path.split(".").reduce<unknown>((current, segment) => {
    if (current && typeof current === "object" && segment in current) {
      return (current as Record<string, unknown>)[segment];
    }
    return undefined;
  }, object);
  return typeof value === "string" ? value : undefined;
}

function collectLeafPaths(
  object: Record<string, unknown>,
  prefix = "",
  out: string[] = [],
): string[] {
  for (const [key, value] of Object.entries(object)) {
    const nextPath = prefix ? `${prefix}.${key}` : key;
    if (typeof value === "string") {
      out.push(nextPath);
    } else if (value && typeof value === "object" && !Array.isArray(value)) {
      collectLeafPaths(value as Record<string, unknown>, nextPath, out);
    }
  }
  return out;
}

function collectPrefixKeys(pack: Record<string, unknown>): string[] {
  return collectLeafPaths(pack).filter((leafPath) =>
    DESKTOP_PREVIEW_KEY_PREFIXES.some((prefix) => leafPath.startsWith(prefix)),
  );
}

const prunedCache = new Map<AppLocale, Readonly<Record<string, string>>>();

export function getDesktopPack(locale: string): Record<string, unknown> {
  if (locale in DESKTOP_PACKS) {
    return DESKTOP_PACKS[locale as AppLocale];
  }
  return DESKTOP_PACKS["en-US"];
}

export function pruneDesktopFallbackMessages(
  localePack: Record<string, unknown>,
  enPack: Record<string, unknown>,
): Readonly<Record<string, string>> {
  const pruned: Record<string, string> = {};

  for (const key of DESKTOP_PREVIEW_EXACT_KEYS) {
    const localeBase = getByPath(localePack, key);
    let localeHasAnyPlural = false;
    for (const suffix of PLURAL_SUFFIXES) {
      const val = getByPath(localePack, `${key}${suffix}`);
      if (val !== undefined) {
        pruned[`${key}${suffix}`] = val;
        localeHasAnyPlural = true;
      }
    }
    if (localeBase !== undefined) {
      pruned[key] = localeBase;
    } else if (!localeHasAnyPlural) {
      const enBase = getByPath(enPack, key);
      if (enBase !== undefined) {
        pruned[key] = enBase;
      }
      for (const suffix of PLURAL_SUFFIXES) {
        const enPlural = getByPath(enPack, `${key}${suffix}`);
        if (enPlural !== undefined) {
          pruned[`${key}${suffix}`] = enPlural;
        }
      }
    } else {
      // Locale defines plural forms; fill missing standard plural slots from en-US
      // without copying `_zero`, so a locale that intentionally omits `_zero` falls
      // through to its own plural rule for count=0 instead of English's `_zero`.
      for (const suffix of PLURAL_SUFFIXES) {
        if (suffix === "_zero") {
          continue;
        }
        const pluralKey = `${key}${suffix}`;
        if (!(pluralKey in pruned)) {
          const enPlural = getByPath(enPack, pluralKey);
          if (enPlural !== undefined) {
            pruned[pluralKey] = enPlural;
          }
        }
      }
      const enBase = getByPath(enPack, key);
      if (enBase !== undefined) {
        pruned[key] = enBase;
      }
    }
  }

  const prefixKeySet = new Set([...collectPrefixKeys(enPack), ...collectPrefixKeys(localePack)]);
  for (const key of prefixKeySet) {
    if (key in pruned) continue;
    const value = getByPath(localePack, key) ?? getByPath(enPack, key);
    if (value !== undefined) {
      pruned[key] = value;
    }
  }

  return pruned;
}

/**
 * Server-only helper that extracts only the ~100 desktop i18n keys needed by
 * the site's desktop preview for a single locale (with `en-US` fallback baked
 * in), avoiding bundling all 11 full 808 KB desktop locale packs into client JS.
 */
export function getPrunedDesktopFallbackMessages(
  locale: AppLocale,
): Readonly<Record<string, string>> {
  const cached = prunedCache.get(locale);
  if (cached) {
    return cached;
  }

  const pruned = pruneDesktopFallbackMessages(getDesktopPack(locale), DESKTOP_PACKS["en-US"]);
  prunedCache.set(locale, pruned);
  return pruned;
}
