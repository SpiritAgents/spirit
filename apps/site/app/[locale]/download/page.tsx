import type { Metadata } from "next";

import { DownloadPage } from "@/components/download-page";
import { DEFAULT_LOCALE, isSupportedLocale } from "@/i18n/config";
import { getPrunedDesktopFallbackMessages } from "@/i18n/desktop-packs";
import { DesktopFallbackMessagesProvider } from "@/i18n/provider";
import { buildPageMetadata } from "@/lib/page-metadata";

type PageProps = {
  params: Promise<{ locale: string }>;
};

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { locale } = await params;
  return buildPageMetadata(locale, "download");
}

export default async function LocaleDownloadPage({ params }: PageProps) {
  const { locale: localeParam } = await params;
  const locale = isSupportedLocale(localeParam) ? localeParam : DEFAULT_LOCALE;

  return (
    <DesktopFallbackMessagesProvider messages={getPrunedDesktopFallbackMessages(locale)}>
      <DownloadPage />
    </DesktopFallbackMessagesProvider>
  );
}
