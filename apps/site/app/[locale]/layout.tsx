import type { ReactNode } from "react";
import { notFound } from "next/navigation";

import { AppProviders } from "@/components/app-providers";
import {
  getLocaleDirection,
  isSupportedLocale,
  SUPPORTED_LOCALES,
  type AppLocale,
} from "@/i18n/config";
import { getRawMessages } from "@/i18n/messages";
import { THEME_BOOT_SCRIPT } from "@/lib/theme-boot";

import "streamdown/styles.css";
import "@/index.css";

export function generateStaticParams() {
  return SUPPORTED_LOCALES.map((locale) => ({ locale }));
}

export default async function LocaleLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale: localeParam } = await params;

  if (!isSupportedLocale(localeParam)) {
    notFound();
  }

  const locale = localeParam as AppLocale;
  const dir = getLocaleDirection(locale);
  const rawMessages = getRawMessages(locale);

  return (
    <html lang={locale} dir={dir} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
      </head>
      <body>
        <AppProviders locale={locale} rawMessages={rawMessages}>
          {children}
        </AppProviders>
      </body>
    </html>
  );
}
