import { product } from "@spiritagent/product";

import { FALLBACK_LANGUAGE, isValidLanguage } from "@spiritagent/i18n/ui-locale";

/**
 * Localized docs site URL for a docs path such as "/agent/tools#web_search".
 * Unknown or unsupported languages fall back to the en-US docs.
 */
export function siteDocsUrl(language: string, docsPath: string): string {
  const locale = isValidLanguage(language) ? language : FALLBACK_LANGUAGE;
  return `${product.websiteOrigin}/${locale}/docs${docsPath}`;
}
