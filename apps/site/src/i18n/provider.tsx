"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";

import { getLocalePath, type AppLocale } from "@/i18n/config";
import { hydrateMessages, type JsonMessages } from "@/i18n/hydrate";
import type { Messages } from "@/i18n/messages";
import type { DesktopFallbackMessages } from "@/lib/desktop-i18n-map";

const EMPTY_DESKTOP_FALLBACK_MESSAGES: DesktopFallbackMessages = {};

type LocaleContextValue = {
  locale: AppLocale;
  messages: Messages;
  desktopFallbackMessages: DesktopFallbackMessages;
  localizedPath: (suffix?: string) => string;
};

const LocaleContext = createContext<LocaleContextValue | null>(null);
const DesktopFallbackMessagesContext = createContext<DesktopFallbackMessages | null>(null);

export function LocaleProvider({
  locale,
  rawMessages,
  desktopFallbackMessages = EMPTY_DESKTOP_FALLBACK_MESSAGES,
  children,
}: {
  locale: AppLocale;
  rawMessages: JsonMessages;
  desktopFallbackMessages?: DesktopFallbackMessages;
  children: ReactNode;
}) {
  const messages = useMemo(() => hydrateMessages(rawMessages), [rawMessages]);
  const value = useMemo<LocaleContextValue>(
    () => ({
      locale,
      messages,
      desktopFallbackMessages,
      localizedPath: (suffix = "") => getLocalePath(locale, suffix),
    }),
    [desktopFallbackMessages, locale, messages],
  );

  return <LocaleContext.Provider value={value}>{children}</LocaleContext.Provider>;
}

/**
 * Provides route-scoped pruned desktop fallback translations so non-preview
 * routes (`/docs`, `/blog`, `/download`) do not serialize desktop preview copy.
 */
export function DesktopFallbackMessagesProvider({
  messages,
  children,
}: {
  messages: DesktopFallbackMessages;
  children: ReactNode;
}) {
  return (
    <DesktopFallbackMessagesContext.Provider value={messages}>
      {children}
    </DesktopFallbackMessagesContext.Provider>
  );
}

export function useDesktopFallbackMessages(): DesktopFallbackMessages {
  const routeScoped = useContext(DesktopFallbackMessagesContext);
  const localeContext = useContext(LocaleContext);
  return routeScoped ?? localeContext?.desktopFallbackMessages ?? EMPTY_DESKTOP_FALLBACK_MESSAGES;
}

export function useI18n(): LocaleContextValue {
  const context = useContext(LocaleContext);
  if (!context) {
    throw new Error("useI18n must be used within LocaleProvider");
  }

  return context;
}
