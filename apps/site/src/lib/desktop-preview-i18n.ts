import { useMemo } from "react";

import { DEFAULT_LOCALE } from "@/i18n/config";
import { useDesktopFallbackMessages, useI18n } from "@/i18n/provider";
import { createDesktopTranslator, resolveDesktopTranslation } from "@/lib/desktop-i18n-map";

type TranslationParams = Record<string, string | number | boolean | null | undefined> & {
  defaultValue?: string;
};

export function useTranslation() {
  const { locale, messages } = useI18n();
  const desktopFallbackMessages = useDesktopFallbackMessages();
  return useMemo(
    () => createDesktopTranslator(locale, messages, desktopFallbackMessages),
    [desktopFallbackMessages, locale, messages],
  );
}

const defaultLocale = DEFAULT_LOCALE;
const defaultMessages = {
  desktop: {
    titleBar: {
      appMenuAria: "Application menu",
      file: "File",
      edit: "Edit",
      view: "View",
      window: "Window",
      help: "Help",
      minimize: "Minimize",
      maximize: "Maximize",
      close: "Close",
    },
    threadSidebar: {
      currentWorkspace: "Current workspace",
      newThread: "New Thread",
      extensionsButton: "Extensions",
      settingsTabsAria: "Settings tabs",
      workspaceThreadsAria: "Workspace Threads",
      settingsNavSidebarAria: "Settings navigation sidebar",
      threadsSidebarAria: "Threads Sidebar",
      workspacesHeading: "Workspaces",
      settingsHeading: "Settings",
    },
    conversation: {
      workspaceSelectorAria: "Choose workspace",
      workspaceSearchPlaceholder: "Search workspaces",
      addWorkspace: "Add workspace",
      noMatches: "No matches",
      selectModelAria: "Choose model",
      modelFilterPlaceholder: "Filter models",
      noModels: "No models available",
      sendTitle: "Send",
    },
    window: {
      toolbarAria: "Sidebar and tools",
      hideSidebar: "Hide sidebar",
      showSidebar: "Show sidebar",
      collapseTools: "Collapse tools",
      expandTools: "Expand tools",
      commitButton: "Commit",
      newThread: "New Thread",
    },
    files: { noWorkspace: "No workspace" },
    tools: {
      resizeAria: "Resize tools panel",
      filesTab: "Files",
      terminalTab: "Terminal",
      gitTab: "Git",
    },
    models: { heading: "Models", connectProvider: "Connect Provider" },
  },
};

const i18n = {
  t: (key: string, params?: TranslationParams) =>
    resolveDesktopTranslation(key, defaultLocale, defaultMessages, params),
  language: defaultLocale,
};

export default i18n;
