import type { ReactNode } from "react";
import { notFound } from "next/navigation";

import { AppProviders } from "@/components/app-providers";
import { isSupportedLocale, SUPPORTED_LOCALES, type AppLocale } from "@/i18n/config";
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

  return (
    <html lang={locale} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
      </head>
      <body>
        <AppProviders locale={locale}>{children}</AppProviders>
      </body>
    </html>
  );
}
