"use client";

import { useEffect, type ReactNode } from "react";
import { Direction } from "radix-ui";

import { installMacControlEnterActivationGuard } from "@spiritagent/ui/context-menu";
import { installScrollHoverKeepalive } from "@spiritagent/ui/scroll-hover-keepalive";

import { ThemeProvider } from "@/components/theme-provider";
import { getLocaleDirection, type AppLocale } from "@/i18n/config";
import { LocaleProvider } from "@/i18n/provider";
import { clearDemoWindowLayoutPrefs } from "@/lib/layout-prefs";

export function AppProviders({ locale, children }: { locale: AppLocale; children: ReactNode }) {
  useEffect(() => {
    clearDemoWindowLayoutPrefs();
    installScrollHoverKeepalive();
    return installMacControlEnterActivationGuard();
  }, []);

  const dir = getLocaleDirection(locale);

  return (
    <Direction.DirectionProvider dir={dir}>
      <ThemeProvider>
        <LocaleProvider locale={locale}>{children}</LocaleProvider>
      </ThemeProvider>
    </Direction.DirectionProvider>
  );
}
