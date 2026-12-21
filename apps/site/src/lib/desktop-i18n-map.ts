import { interpolateWithCjkSpacing } from "@spiritagent/ui/cjk";
import type { AppLocale } from "@/i18n/config";
import { interpolateProductCopy } from "@/i18n/product-copy";
import type { Messages } from "@/i18n/messages";

export type DesktopFallbackMessages = Readonly<Record<string, string>>;

const EMPTY_DESKTOP_FALLBACK_MESSAGES: DesktopFallbackMessages = {};
const pluralRulesCache = new Map<AppLocale, Intl.PluralRules>();

function getPluralRules(locale: AppLocale): Intl.PluralRules {
  let rules = pluralRulesCache.get(locale);
  if (!rules) {
    rules = new Intl.PluralRules(locale);
    pluralRulesCache.set(locale, rules);
  }
  return rules;
}

type TranslationParams = Record<string, string | number | boolean | null | undefined> & {
  defaultValue?: string;
};

const MESSAGE_PATHS: Record<string, string> = {
  "titleBar.appMenu": "desktop.titleBar.appMenuAria",
  "titleBar.file": "desktop.titleBar.file",
  "titleBar.edit": "desktop.titleBar.edit",
  "titleBar.view": "desktop.titleBar.view",
  "titleBar.window": "desktop.titleBar.window",
  "titleBar.help": "desktop.titleBar.help",
  "titleBar.minimize": "desktop.titleBar.minimize",
  "titleBar.maximize": "desktop.titleBar.maximize",
  "titleBar.close": "desktop.titleBar.close",
  "titleBar.newThread": "desktop.window.newThread",
  "titleBar.quit": "desktop.titleBar.close",
  "titleBar.undo": "desktop.titleBar.edit",
  "titleBar.redo": "desktop.titleBar.edit",
  "titleBar.cut": "desktop.titleBar.edit",
  "titleBar.copy": "desktop.titleBar.edit",
  "titleBar.paste": "desktop.titleBar.edit",
  "titleBar.selectAll": "desktop.titleBar.edit",
  "titleBar.reload": "desktop.titleBar.view",
  "titleBar.forceReload": "desktop.titleBar.view",
  "titleBar.devTools": "desktop.titleBar.view",
  "titleBar.toggleFullscreen": "desktop.titleBar.view",
  "titleBar.about": "desktop.titleBar.help",
  "app.sidebarAndTools": "desktop.window.toolbarAria",
  "app.hideSidebar": "desktop.window.hideSidebar",
  "app.showSidebar": "desktop.window.showSidebar",
  "app.collapseTools": "desktop.window.collapseTools",
  "app.expandTools": "desktop.window.expandTools",
  "app.selectWorkspace": "desktop.conversation.workspaceSelectorAria",
  "app.searchWorkspace": "desktop.conversation.workspaceSearchPlaceholder",
  "app.addWorkspace": "desktop.conversation.addWorkspace",
  "app.noMatches": "desktop.conversation.noMatches",
  "app.selectModel": "desktop.conversation.selectModelAria",
  "app.filterModels": "desktop.conversation.modelFilterPlaceholder",
  "app.noModelsAvailable": "desktop.conversation.noModels",
  "app.send": "desktop.conversation.sendTitle",
  "app.abort": "desktop.conversation.sendTitle",
  "threadSidebar.newThread": "desktop.threadSidebar.newThread",
  "threadSidebar.currentWorkspace": "desktop.threadSidebar.currentWorkspace",
  "threadSidebar.extensions": "desktop.threadSidebar.extensionsButton",
  "threadSidebar.settingsTabsAria": "desktop.threadSidebar.settingsTabsAria",
  "threadSidebar.workspaceThreadsAria": "desktop.threadSidebar.workspaceThreadsAria",
  "threadSidebar.settingsNavAria": "desktop.threadSidebar.settingsNavSidebarAria",
  "threadSidebar.threadNavAria": "desktop.threadSidebar.threadsSidebarAria",
  "threadSidebar.workspaces": "desktop.threadSidebar.workspacesHeading",
  "threadSidebar.resizeWidth": "desktop.tools.resizeAria",
  "composer.enqueueWhileBusy": "desktop.conversation.sendTitle",
  "git.commit": "desktop.window.commitButton",
  "settings.title": "desktop.threadSidebar.settingsHeading",
  "settings.capabilityLanguageModelLabel": "desktop.models.heading",
  "settings.capabilityImageLabel": "desktop.models.heading",
  "settings.capabilityVideoLabel": "desktop.models.heading",
  "settings.capabilityImageGenerationLabel": "desktop.models.heading",
  "settings.capabilityVideoGenerationLabel": "desktop.models.heading",
  "workspace.files": "desktop.tools.filesTab",
  "workspace.terminal": "desktop.tools.terminalTab",
  "workspace.gitTab": "desktop.tools.gitTab",
};

const DESKTOP_FALLBACK_KEYS: Record<string, string> = {
  "threadSidebar.loadMoreThreads": "threadSidebar.loadMoreThreads",
  "threadSidebar.threadBlocked": "threadSidebar.threadBlocked",
  "threadSidebar.threadCompleted": "threadSidebar.threadCompleted",
  "threadSidebar.threadActions": "threadSidebar.threadActions",
  "threadSidebar.workspaceActions": "threadSidebar.workspaceActions",
  "threadSidebar.deleteThread": "threadSidebar.deleteThread",
  "threadSidebar.cannotDeleteBusyThread": "threadSidebar.cannotDeleteBusyThread",
  "threadSidebar.deleteThreadConfirmTitle": "threadSidebar.deleteThreadConfirmTitle",
  "threadSidebar.deleteThreadConfirmDescription": "threadSidebar.deleteThreadConfirmDescription",
  "threadSidebar.removeWorkspaceConfirmTitle": "threadSidebar.removeWorkspaceConfirmTitle",
  "threadSidebar.removeWorkspaceConfirmDescription":
    "threadSidebar.removeWorkspaceConfirmDescription",
  "threadSidebar.noWorkspaceThreads": "threadSidebar.noWorkspaceThreads",
  "threadSidebar.extensionSettings": "threadSidebar.extensionSettings",
  "composer.selectBranch": "composer.selectBranch",
  "composer.selectWorkLocation": "composer.selectWorkLocation",
  "composer.workLocationLocal": "composer.workLocationLocal",
  "composer.workLocationNewWorktree": "composer.workLocationNewWorktree",
  "composer.selectApprovalLevel": "composer.selectApprovalLevel",
  "composer.approvalDefault": "composer.approvalDefault",
  "composer.approvalBypass": "composer.approvalBypass",
  "error.noBranch": "error.noBranch",
  "common.back": "common.back",
  "common.running": "common.running",
  "common.cancel": "common.cancel",
  "common.delete": "common.delete",
  "common.remove": "common.remove",
  "titleBar.quit": "titleBar.quit",
  "titleBar.undo": "titleBar.undo",
  "titleBar.redo": "titleBar.redo",
  "titleBar.cut": "titleBar.cut",
  "titleBar.copy": "titleBar.copy",
  "titleBar.paste": "titleBar.paste",
  "titleBar.selectAll": "titleBar.selectAll",
  "titleBar.reload": "titleBar.reload",
  "titleBar.forceReload": "titleBar.forceReload",
  "titleBar.devTools": "titleBar.devTools",
  "titleBar.toggleFullscreen": "titleBar.toggleFullscreen",
  "titleBar.about": "titleBar.about",
};

function getByPath(object: unknown, path: string): string | undefined {
  const value = path.split(".").reduce<unknown>((current, segment) => {
    if (current && typeof current === "object" && segment in current) {
      return (current as Record<string, unknown>)[segment];
    }
    return undefined;
  }, object);
  return typeof value === "string" ? value : undefined;
}

const TRANSLATION_PLACEHOLDER_PATTERN = /\{\{([^{}]+)\}\}|\{([^{}]+)\}/gu;

function formatTranslation(template: string, params?: TranslationParams): string {
  const productTemplate = interpolateProductCopy(template);
  if (!params) {
    return productTemplate;
  }
  if (params.defaultValue && template === params.defaultValue) {
    return productTemplate;
  }
  return interpolateWithCjkSpacing(
    productTemplate,
    (name) => {
      if (name === "defaultValue" || !Object.hasOwn(params, name)) {
        return undefined;
      }
      const value = params[name];
      return value == null ? "" : String(value);
    },
    TRANSLATION_PLACEHOLDER_PATTERN,
  );
}

function getFlatFallback(
  desktopFallbackMessages: DesktopFallbackMessages,
  key: string,
): string | undefined {
  return Object.hasOwn(desktopFallbackMessages, key) ? desktopFallbackMessages[key] : undefined;
}

function resolvePluralSuffix(
  count: number | undefined,
  locale: AppLocale,
  desktopPath: string,
  desktopFallbackMessages: DesktopFallbackMessages,
): string {
  if (count == null) {
    return "";
  }
  if (count === 0 && getFlatFallback(desktopFallbackMessages, `${desktopPath}_zero`)) {
    return "_zero";
  }
  return `_${getPluralRules(locale).select(count)}`;
}

export function resolveDesktopTranslation(
  key: string,
  locale: AppLocale,
  messages: Messages | Record<string, unknown>,
  params?: TranslationParams,
  desktopFallbackMessages: DesktopFallbackMessages = EMPTY_DESKTOP_FALLBACK_MESSAGES,
): string {
  const messagePath = MESSAGE_PATHS[key];
  const fromMessages = messagePath ? getByPath(messages, messagePath) : undefined;
  const desktopPath = DESKTOP_FALLBACK_KEYS[key] ?? key;
  const count = typeof params?.count === "number" ? params.count : undefined;
  const pluralSuffix = resolvePluralSuffix(count, locale, desktopPath, desktopFallbackMessages);
  const fromDesktop =
    (pluralSuffix
      ? getFlatFallback(desktopFallbackMessages, `${desktopPath}${pluralSuffix}`)
      : undefined) ??
    (pluralSuffix && pluralSuffix !== "_other"
      ? getFlatFallback(desktopFallbackMessages, `${desktopPath}_other`)
      : undefined) ??
    getFlatFallback(desktopFallbackMessages, desktopPath);
  const template =
    fromMessages ?? fromDesktop ?? params?.defaultValue ?? key.split(".").pop() ?? key;
  return formatTranslation(template, params);
}

export function createDesktopTranslator(
  locale: AppLocale,
  messages: Messages,
  desktopFallbackMessages: DesktopFallbackMessages = EMPTY_DESKTOP_FALLBACK_MESSAGES,
) {
  const t = (key: string, params?: TranslationParams) =>
    resolveDesktopTranslation(key, locale, messages, params, desktopFallbackMessages);
  return { t, i18n: { t, language: locale } };
}
