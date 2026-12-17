import { product } from "@spiritagent/product";
import { getLocalePath, type AppLocale } from "@/i18n/config";
import { messagesByLocale } from "@/i18n/messages";
import { SPIRIT_GITHUB_REPO_URL, SPIRIT_RELEASES_URL } from "@/lib/github-links";
import { SPIRIT_CLI_INSTALL_CURL } from "@/lib/spirit-cli-install-command";

const DEFAULT_SITE_ORIGIN = product.websiteOrigin;

export function getSiteOrigin(): string {
  const vercelPreviewOrigin =
    process.env.VERCEL_ENV === "preview" && process.env.VERCEL_URL
      ? `https://${process.env.VERCEL_URL}`
      : undefined;
  return (process.env.SITE_URL ?? vercelPreviewOrigin ?? DEFAULT_SITE_ORIGIN).replace(/\/$/, "");
}

function localePath(locale: AppLocale, suffix = ""): string {
  return getLocalePath(locale, suffix);
}

function headingLinesToMarkdown(lines: string[], level: 1 | 2): string {
  const prefix = "#".repeat(level);
  return `${prefix} ${lines.join(" ")}`;
}

export function renderSiteMarkdown(locale: AppLocale): string {
  const messages = messagesByLocale[locale];
  const nav = messages.hero.nav;
  const fm = messages.footer;
  const base = localePath(locale);
  const year = new Date().getFullYear();
  const trio = messages.landing.trio;

  const lines = [
    headingLinesToMarkdown(messages.hero.headline.split("\n"), 1),
    "",
    `[${messages.common.download}](${SPIRIT_GITHUB_REPO_URL}/releases/latest)`,
    "",
    "---",
    "",
    headingLinesToMarkdown(messages.landing.agent.featureHeading, 2),
    "",
    messages.landing.agent.featureBody,
    "",
    `${messages.landing.agent.subscriptionNote}${/[。！？]$/.test(messages.landing.agent.subscriptionNote) ? "" : " "}[${messages.landing.agent.subscriptionNoteLink}](${localePath(locale, "/docs/providers")})`,
    "",
    headingLinesToMarkdown(messages.landing.connectors.featureHeading, 2),
    "",
    messages.landing.connectors.featureBody,
    "",
    `## ${trio.completion.title}`,
    "",
    trio.completion.body,
    "",
    `## ${trio.toolCards.title}`,
    "",
    trio.toolCards.body,
    "",
    `## ${trio.placeholder.title}`,
    "",
    trio.placeholder.body,
    "",
    `## ${messages.landing.ctaTitle}`,
    "",
    `[${messages.common.download}](${SPIRIT_GITHUB_REPO_URL}/releases/latest)`,
    "",
    "---",
    "",
    `### ${fm.columns.features}`,
    "",
    `- [${nav.agent}](${base}#agent)`,
    `- [${nav.connectors}](${base}#connectors)`,
    "",
    `### ${fm.columns.resources}`,
    "",
    `- [${nav.docs}](${localePath(locale, "/docs")})`,
    `- [${nav.blog}](${localePath(locale, "/blog")})`,
    `- [${fm.changelog}](${SPIRIT_RELEASES_URL})`,
    `- [${fm.openSourceLicenses}](/notice.md)`,
    "",
    fm.copyrightLine(year),
    "",
    `[X](${product.xUrl}) · [GitHub](${SPIRIT_GITHUB_REPO_URL})`,
  ];

  return `${lines.join("\n")}\n`;
}

export function renderDownloadMarkdown(locale: AppLocale): string {
  const messages = messagesByLocale[locale];
  const download = messages.download;
  const downloadPath = localePath(locale, "download");

  return [
    `# ${download.title}`,
    "",
    download.metaDescription,
    "",
    `## ${download.desktop}`,
    "",
    `[${messages.common.download}](${SPIRIT_GITHUB_REPO_URL}/releases/latest)`,
    "",
    `## ${download.cli}`,
    "",
    download.copyInstall,
    "",
    "```bash",
    SPIRIT_CLI_INSTALL_CURL,
    "```",
    "",
    `## ${download.acp}`,
    "",
    download.comingSoonJoke,
    "",
    `[${messages.common.brand}](${localePath(locale)}) · [${messages.common.download}](${downloadPath})`,
    "",
  ].join("\n");
}
