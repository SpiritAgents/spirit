// Capability groups for the extension detail page: everything the extension contributes,
// grouped as MCPs / Rules / Hooks / Skills / Desktop with settings-style section labels.
// Rows sit on the page background without a card surface, matching Information.

import { useTranslation } from "react-i18next";

import {
  Monitor,
  Plug,
  Puzzle,
  ScrollText,
  ShieldCheck,
  Sparkles,
  Wand2,
  Webhook,
} from "lucide-react";
import type { ElementType, ReactNode } from "react";

import { DESKTOP_LIST_ITEM_PRIMARY_CLASS } from "@/lib/desktop-typography";
import { cn } from "@spiritagent/ui/cn";
import { ExtensionTabIcon } from "@/components/extension-tab-icon";
import { ProviderIcon } from "@/components/settings/models/provider-icon";
import type {
  DesktopExtensionAuthorization,
  DesktopExtensionListItem,
  DesktopMarketplaceCatalogEntry,
  ProviderContributionSummaryDto,
} from "@spiritagent/api/types";

type ScopedAuthorization = DesktopExtensionAuthorization & {
  scope?: "extension" | "provider-instance";
};

type DeclaredProviderSummary = {
  id: string;
  displayName: string;
  iconDataUrl?: string;
  iconMonochrome?: boolean;
};

/** Structural subset shared by installed list items and marketplace catalog entries. */
type ContributionItem = Pick<
  DesktopExtensionListItem,
  | "id"
  | "instructionContributions"
  | "desktopCss"
  | "desktopSettingsPage"
  | "desktopViews"
  | "desktopTabs"
  | "authorizations"
  | "automationTriggers"
  | "requestedCapabilities"
  | "registeredContributionPoints"
  | "customContributions"
> & {
  providers?: readonly DeclaredProviderSummary[];
};

type ContributionEntry = {
  key: string;
  icon: ElementType;
  iconClassName?: string;
  iconNode?: ReactNode;
  title: string;
  overview?: string;
  /**
   * Declaration-level placeholder: the marketplace index declares the
   * capability, but the package files are not locally readable (a remote
   * http-index entry that is not installed yet), so the row cannot name
   * concrete contributions.
   */
  declared?: boolean;
};

type ContributionGroup = {
  key: string;
  label: string;
  items: ContributionEntry[];
};

export function MarketplaceContributionGroups({
  item,
  providerContributions,
}: {
  item: ContributionItem | DesktopMarketplaceCatalogEntry;
  providerContributions?: readonly ProviderContributionSummaryDto[];
}) {
  const { t } = useTranslation();

  const groups: ContributionGroup[] = [];
  const contributions = item.instructionContributions;
  const declaredCapabilities = new Set(item.requestedCapabilities ?? []);
  const declaredEntry = (key: string, icon: ElementType): ContributionEntry => ({
    key: `declared:${key}`,
    icon,
    title: t("marketplace.declaredContribution"),
    declared: true,
  });

  const matchingProviders: DeclaredProviderSummary[] =
    providerContributions && providerContributions.length > 0
      ? providerContributions.map((provider) => ({
          id: provider.providerId,
          displayName: provider.displayName,
          ...(provider.iconDataUrl ? { iconDataUrl: provider.iconDataUrl } : {}),
          iconMonochrome: provider.iconMonochrome,
        }))
      : [...(((item as ContributionItem).providers ?? []) as readonly DeclaredProviderSummary[])];

  const providerAuthIds = new Set(
    (providerContributions ?? [])
      .map((provider) => provider.authorization)
      .filter((id): id is string => Boolean(id)),
  );

  if (matchingProviders.length > 0) {
    groups.push({
      key: "providers",
      label: t("marketplace.contributionGroupProviders"),
      items: matchingProviders.map((provider) => ({
        key: `provider:${provider.id}`,
        icon: Sparkles,
        iconNode: (
          <ProviderIcon
            iconDataUrl={provider.iconDataUrl}
            monochrome={provider.iconMonochrome}
            className="size-4 text-foreground"
          />
        ),
        title: provider.displayName,
      })),
    });
  } else if (declaredCapabilities.has("provider")) {
    groups.push({
      key: "providers",
      label: t("marketplace.contributionGroupProviders"),
      items: [declaredEntry("provider", Sparkles)],
    });
  }

  const mcpItems: ContributionEntry[] = (contributions?.mcp ?? []).map((server) => ({
    key: `mcp:${server.name}`,
    icon: Plug,
    title: server.displayName,
  }));
  if (mcpItems.length > 0) {
    groups.push({ key: "mcps", label: t("settings.mcps"), items: mcpItems });
  } else if (declaredCapabilities.has("mcp")) {
    groups.push({ key: "mcps", label: t("settings.mcps"), items: [declaredEntry("mcp", Plug)] });
  }

  const rule = contributions?.rules;
  if (rule) {
    groups.push({
      key: "rules",
      label: t("settings.rules"),
      items: [
        {
          key: "rule",
          icon: ScrollText,
          title: rule.displayName,
          overview: rule.summary,
        },
      ],
    });
  } else if (declaredCapabilities.has("rules")) {
    groups.push({
      key: "rules",
      label: t("settings.rules"),
      items: [declaredEntry("rules", ScrollText)],
    });
  }

  const hookItems: ContributionEntry[] = (contributions?.hooks ?? []).map((hook) => ({
    key: `hook:${hook.event}`,
    icon: Webhook,
    title: hook.displayName,
  }));
  if (hookItems.length > 0) {
    groups.push({ key: "hooks", label: t("settings.hooks"), items: hookItems });
  } else if (declaredCapabilities.has("hooks")) {
    groups.push({
      key: "hooks",
      label: t("settings.hooks"),
      items: [declaredEntry("hooks", Webhook)],
    });
  }

  const skillItems: ContributionEntry[] = (contributions?.skills ?? []).map((skill) => ({
    key: `skill:${skill.name}`,
    icon: Wand2,
    title: skill.displayName,
    overview: skill.summary,
  }));
  if (skillItems.length > 0) {
    groups.push({ key: "skills", label: t("settings.skills"), items: skillItems });
  } else if (declaredCapabilities.has("skills")) {
    groups.push({
      key: "skills",
      label: t("settings.skills"),
      items: [declaredEntry("skills", Wand2)],
    });
  }

  const extensionAuthorizations = (
    (item.authorizations ?? []) as readonly ScopedAuthorization[]
  ).filter(
    (authorization) =>
      authorization.scope !== "provider-instance" && !providerAuthIds.has(authorization.id),
  );
  if (extensionAuthorizations.length > 0) {
    groups.push({
      key: "authorizations",
      label: t("marketplace.contributionGroupAuthorization"),
      items: extensionAuthorizations.map((authorization) => ({
        key: `authorization:${authorization.id}`,
        icon: ShieldCheck,
        title: authorization.displayName,
      })),
    });
  }

  if (item.automationTriggers?.length) {
    groups.push({
      key: "automation-triggers",
      label: t("marketplace.contributionGroupAutomationTriggers"),
      items: item.automationTriggers.map((trigger) => ({
        key: `automation-trigger:${trigger.kind}`,
        icon: Monitor,
        iconNode: (
          <ExtensionTabIcon
            extensionId={item.id}
            icon={trigger.icon}
            className="size-4 text-foreground"
          />
        ),
        title: trigger.name,
        overview: trigger.description,
      })),
    });
  }

  const desktopItems: ContributionEntry[] = [];
  if (item.desktopCss?.length) {
    desktopItems.push({
      key: "desktop:style",
      icon: Monitor,
      title: t("marketplace.contributionStyleTitle"),
    });
  }
  if (item.desktopSettingsPage) {
    desktopItems.push({
      key: "desktop:settings",
      icon: Monitor,
      title: t("threadSidebar.extensionSettings"),
    });
  }
  if (item.desktopViews?.length) {
    desktopItems.push({
      key: "desktop:views",
      icon: Monitor,
      title: t("marketplace.contributionViewsTitle"),
    });
  }
  for (const tab of item.desktopTabs ?? []) {
    desktopItems.push({
      key: `desktop:tab:${tab.id}`,
      icon: Monitor,
      iconNode: (
        <ExtensionTabIcon
          extensionId={item.id}
          icon={tab.icon}
          className="size-4 text-foreground"
        />
      ),
      title: tab.name,
    });
  }
  if (desktopItems.length > 0) {
    groups.push({
      key: "desktop",
      label: t("marketplace.contributionGroupDesktop"),
      items: desktopItems,
    });
  }

  if (item.registeredContributionPoints?.length) {
    groups.push({
      key: "contribution-points",
      label: t("marketplace.contributionGroupContributionPoints"),
      items: item.registeredContributionPoints.map((point) => ({
        key: `contribution-point:${point.id}`,
        icon: Puzzle,
        ...(point.icon
          ? {
              iconNode: (
                <ExtensionTabIcon
                  extensionId={item.id}
                  icon={point.icon}
                  className="size-4 text-foreground"
                />
              ),
            }
          : {}),
        title: point.displayName,
        ...(point.description ? { overview: point.description } : {}),
      })),
    });
  }

  if (item.customContributions?.length) {
    const declarativeGroupsByOwner = new Map<
      string,
      { label: string; items: ContributionEntry[] }
    >();
    const trailingGroups: ContributionGroup[] = [];

    for (const contribution of item.customContributions) {
      if (contribution.ownerExtensionId) {
        if (contribution.mode === "declarative") {
          let ownerGroup = declarativeGroupsByOwner.get(contribution.ownerExtensionId);
          if (!ownerGroup) {
            ownerGroup = {
              label: contribution.ownerExtensionDisplayName ?? contribution.ownerExtensionId,
              items: [],
            };
            declarativeGroupsByOwner.set(contribution.ownerExtensionId, ownerGroup);
          }
          ownerGroup.items.push({
            key: `custom-declarative:${contribution.pointId}`,
            icon: Puzzle,
            ...(contribution.pointIcon
              ? {
                  iconNode: (
                    <ExtensionTabIcon
                      extensionId={contribution.ownerExtensionId}
                      icon={contribution.pointIcon}
                      className="size-4 text-foreground"
                    />
                  ),
                }
              : {}),
            title: contribution.pointDisplayName ?? contribution.pointId,
            ...(contribution.pointDescription ? { overview: contribution.pointDescription } : {}),
          });
        } else {
          const entries = contribution.items ?? [];
          if (entries.length > 0) {
            trailingGroups.push({
              key: `custom-list:${contribution.pointId}`,
              label: contribution.pointDisplayName ?? contribution.pointId,
              items: entries.map((entry, index) => {
                const resolvedIcon = entry.icon ?? contribution.pointIcon;
                const iconExtensionId = entry.icon ? item.id : contribution.ownerExtensionId!;
                return {
                  key: `custom-list:${contribution.pointId}:${index}`,
                  icon: Puzzle,
                  ...(resolvedIcon
                    ? {
                        iconNode: (
                          <ExtensionTabIcon
                            extensionId={iconExtensionId}
                            icon={resolvedIcon}
                            className="size-4 text-foreground"
                          />
                        ),
                      }
                    : {}),
                  title: entry.displayName ?? contribution.pointDisplayName ?? contribution.pointId,
                  ...(entry.description ? { overview: entry.description } : {}),
                };
              }),
            });
          }
        }
      } else {
        const entries = contribution.items ?? [];
        const namedEntries = entries.filter((entry) => Boolean(entry.displayName));
        if (contribution.mode === "list" && namedEntries.length > 0) {
          trailingGroups.push({
            key: `custom-unowned:${contribution.pointId}`,
            label: contribution.pointId,
            items: namedEntries.map((entry, index) => ({
              key: `custom-unowned:${contribution.pointId}:${index}`,
              icon: Puzzle,
              ...(entry.icon
                ? {
                    iconNode: (
                      <ExtensionTabIcon
                        extensionId={item.id}
                        icon={entry.icon}
                        className="size-4 text-foreground"
                      />
                    ),
                  }
                : {}),
              title: entry.displayName!,
              ...(entry.description ? { overview: entry.description } : {}),
            })),
          });
        } else if (contribution.mode === "declarative" && entries[0]?.displayName) {
          const entry = entries[0];
          trailingGroups.push({
            key: `custom-unowned:${contribution.pointId}`,
            label: contribution.pointId,
            items: [
              {
                key: `custom-unowned:${contribution.pointId}:0`,
                icon: Puzzle,
                ...(entry.icon
                  ? {
                      iconNode: (
                        <ExtensionTabIcon
                          extensionId={item.id}
                          icon={entry.icon}
                          className="size-4 text-foreground"
                        />
                      ),
                    }
                  : {}),
                title: entry.displayName!,
                ...(entry.description ? { overview: entry.description } : {}),
              },
            ],
          });
        } else if (contribution.mode !== "list" || entries.length > 0) {
          trailingGroups.push({
            key: `custom-unowned:${contribution.pointId}`,
            label: contribution.pointId,
            items: [declaredEntry(`custom:${contribution.pointId}`, Puzzle)],
          });
        }
      }
    }

    for (const [ownerExtensionId, ownerGroup] of declarativeGroupsByOwner) {
      groups.push({
        key: `custom-declarative-owner:${ownerExtensionId}`,
        label: ownerGroup.label,
        items: ownerGroup.items,
      });
    }
    groups.push(...trailingGroups);
  }

  if (groups.length === 0) {
    return null;
  }

  return (
    <div className="space-y-6">
      {groups.map((group) => (
        <section key={group.key} className="space-y-3">
          {/* Section labels match the marketplace list's section headers. */}
          <p className="text-base font-medium text-foreground">{group.label}</p>
          {/* Two-line + icon rows need more air than Information's single-line space-y-2. */}
          <div className="space-y-4">
            {group.items.map((entry) => (
              <div key={entry.key} className="flex items-center gap-3">
                {entry.iconNode ?? (
                  <entry.icon
                    className={cn("size-4 shrink-0", entry.iconClassName ?? "text-foreground")}
                    aria-hidden
                    strokeWidth={1.75}
                  />
                )}
                <div className="min-w-0 flex-1">
                  <span
                    className={cn(
                      DESKTOP_LIST_ITEM_PRIMARY_CLASS,
                      "block truncate",
                      entry.declared && "text-muted-foreground",
                    )}
                  >
                    {entry.title}
                  </span>
                  {entry.overview ? (
                    <span className="mt-0.5 block truncate text-xs leading-5 text-muted-foreground">
                      {entry.overview}
                    </span>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
