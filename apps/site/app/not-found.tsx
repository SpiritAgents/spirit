import type { Metadata } from "next";
import { product } from "@spiritagent/product";

import { AppProviders } from "@/components/app-providers";
import { SiteNotFound } from "@/components/site-not-found";
import { DEFAULT_LOCALE, getLocaleDirection } from "@/i18n/config";
import { getRawMessages, messagesByLocale } from "@/i18n/messages";
import { THEME_BOOT_SCRIPT } from "@/lib/theme-boot";

import "streamdown/styles.css";
import "@/index.css";

const defaultNotFound = messagesByLocale[DEFAULT_LOCALE].notFound;

export const metadata: Metadata = {
  title: `${defaultNotFound.title} | ${product.name}`,
  description: defaultNotFound.description,
};

export default function RootNotFound() {
  return (
    <html lang={DEFAULT_LOCALE} dir={getLocaleDirection(DEFAULT_LOCALE)} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
      </head>
      <body>
        <AppProviders locale={DEFAULT_LOCALE} rawMessages={getRawMessages(DEFAULT_LOCALE)}>
          <SiteNotFound />
        </AppProviders>
      </body>
    </html>
  );
}
