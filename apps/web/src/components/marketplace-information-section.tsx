// Information section for the extension detail page: label / value rows
// without a card surface; rows without data are omitted.

import { getElectronShellBridge } from "@/adapters/electron";
import { useTranslation } from "react-i18next";

import type { DesktopMarketplaceCatalogEntry } from "@spiritagent/api/types";

/** Display text for a website link: strip the protocol scheme and trailing slashes. */
function websiteDisplayText(url: string): string {
  return url.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
}

export function MarketplaceInformationSection({ item }: { item: DesktopMarketplaceCatalogEntry }) {
  const { t } = useTranslation();

  const rows: { key: string; label: string; value: string; onOpen?: () => void }[] = [];
  const authorName = item.author?.name?.trim();
  if (authorName) {
    rows.push({ key: "author", label: t("marketplace.infoAuthor"), value: authorName });
  }
  const category = item.category?.trim();
  if (category) {
    rows.push({
      key: "category",
      label: t("marketplace.infoCategory"),
      value: t(`marketplace.categories.${category}`),
    });
  }
  // Version is always present on a catalog entry.
  rows.push({ key: "version", label: t("marketplace.infoVersion"), value: item.version });
  // The Website row is the project homepage; author.url is the author's own
  // page and stays unused here.
  const websiteUrl = item.homepage?.trim();
  if (websiteUrl) {
    rows.push({
      key: "website",
      label: t("marketplace.infoWebsite"),
      value: websiteDisplayText(websiteUrl),
      onOpen: () => {
        const shell = getElectronShellBridge();
        if (shell) {
          void shell.openUrl(websiteUrl);
        } else {
          window.open(websiteUrl, "_blank", "noopener,noreferrer");
        }
      },
    });
  }
  const email = item.author?.email?.trim();
  if (email) {
    rows.push({
      key: "contact",
      label: t("marketplace.infoContact"),
      value: email,
      onOpen: () => {
        const shell = getElectronShellBridge();
        if (shell) {
          void shell.openEmailComposer(email);
        } else {
          window.open(`mailto:${email}`, "_blank", "noopener,noreferrer");
        }
      },
    });
  }

  return (
    <section aria-label={t("marketplace.information")} className="space-y-3">
      <p className="text-base font-medium text-foreground">{t("marketplace.information")}</p>
      <div className="space-y-2 text-sm">
        {rows.map(({ key, label, value, onOpen }) => (
          <div key={key} className="flex items-baseline">
            <span className="w-24 shrink-0 text-muted-foreground">{label}</span>
            {onOpen ? (
              <button
                type="button"
                className="text-foreground underline underline-offset-2 hover:text-chrome-emphasis/80"
                onClick={onOpen}
              >
                {value}
              </button>
            ) : (
              <span className="text-foreground">{value}</span>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
