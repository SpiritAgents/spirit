"use client";

import { useEffect, type ReactNode } from "react";
import { DirectionProvider } from "@spiritagent/ui/direction";

import { installMacControlEnterActivationGuard } from "@spiritagent/ui/context-menu";
import { installScrollHoverKeepalive } from "@spiritagent/ui/scroll-hover-keepalive";

import { ThemeProvider } from "@/components/theme-provider";
import { getLocaleDirection, type AppLocale } from "@/i18n/config";
import type { JsonMessages } from "@/i18n/hydrate";
import { LocaleProvider } from "@/i18n/provider";
import type { DesktopFallbackMessages } from "@/lib/desktop-i18n-map";
import { clearDemoWindowLayoutPrefs } from "@/lib/layout-prefs";

export function AppProviders({
  locale,
  rawMessages,
  desktopFallbackMessages,
  children,
}: {
  locale: AppLocale;
  rawMessages: JsonMessages;
  desktopFallbackMessages?: DesktopFallbackMessages;
  children: ReactNode;
}) {
  useEffect(() => {
    clearDemoWindowLayoutPrefs();
    installScrollHoverKeepalive();
    return installMacControlEnterActivationGuard();
  }, []);

  const dir = getLocaleDirection(locale);

  return (
    <DirectionProvider dir={dir}>
      <ThemeProvider>
        <LocaleProvider
          locale={locale}
          rawMessages={rawMessages}
          desktopFallbackMessages={desktopFallbackMessages}
        >
          {children}
        </LocaleProvider>
      </ThemeProvider>
    </DirectionProvider>
  );
}
