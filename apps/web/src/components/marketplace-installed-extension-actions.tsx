import { Ellipsis } from "@spiritagent/icons/ellipsis";
import { ShieldCheck, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@spiritagent/ui/button";
import { RovingFocusAction } from "@spiritagent/ui/roving-focus-group";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@spiritagent/ui/dropdown-menu";
import { DESKTOP_OVERLAY_SHORT_LIST_PADDING } from "@/lib/desktop-chrome";
import type {
  DesktopExtensionAuthorization,
  DesktopMarketplaceCatalogEntry,
} from "@spiritagent/api/types";

type ScopedExtensionAuthorization = DesktopExtensionAuthorization & {
  scope?: "extension" | "provider-instance";
};

type MarketplaceInstalledExtensionActionsProps = {
  item: DesktopMarketplaceCatalogEntry;
  authorizationVariant: "default" | "outline" | "secondary";
  disabled?: boolean;
  onToggleEnabled: () => void;
  onRequestUninstall: () => void;
  onAuthorize?: (
    item: DesktopMarketplaceCatalogEntry,
    authorization: DesktopExtensionAuthorization,
  ) => void;
  /** Authorization IDs referenced by `contributes.providers[].authorization` (hidden on extension pages). */
  providerInstanceAuthorizationIds?: ReadonlySet<string>;
  rovingFocusId?: string;
};

export function MarketplaceInstalledExtensionActions({
  item,
  authorizationVariant,
  disabled,
  onToggleEnabled,
  onRequestUninstall,
  onAuthorize,
  providerInstanceAuthorizationIds,
  rovingFocusId,
}: MarketplaceInstalledExtensionActionsProps) {
  const { t } = useTranslation();
  const authorizations = (
    onAuthorize ? ((item.authorizations ?? []) as ScopedExtensionAuthorization[]) : []
  ).filter(
    (authorization) =>
      authorization.scope !== "provider-instance" &&
      !providerInstanceAuthorizationIds?.has(authorization.id),
  );
  const pendingAuthorizations = authorizations.filter(
    (authorization) => authorization.configured === false,
  );
  const configuredAuthorizations = authorizations.filter(
    (authorization) => authorization.configured === true,
  );

  return (
    <>
      {pendingAuthorizations.map((authorization) => (
        <RovingFocusAction key={authorization.id} tabStopId={rovingFocusId}>
          <Button
            type="button"
            variant={authorizationVariant}
            disabled={disabled || item.enabled === false}
            className="shrink-0 self-center"
            data-authorization-configured={authorization.configured}
            onClick={() => onAuthorize?.(item, authorization)}
          >
            <ShieldCheck className="size-4" aria-hidden strokeWidth={1.75} />
            {t("marketplace.authorize")}
          </Button>
        </RovingFocusAction>
      ))}
      <DropdownMenu>
        <RovingFocusAction tabStopId={rovingFocusId}>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-8 shrink-0 self-center"
              title={t("marketplace.moreActions")}
            >
              <Ellipsis className="size-4" aria-hidden strokeWidth={1.75} />
            </Button>
          </DropdownMenuTrigger>
        </RovingFocusAction>
        <DropdownMenuContent align="end" className="min-w-40 p-0">
          <div className={DESKTOP_OVERLAY_SHORT_LIST_PADDING}>
            {configuredAuthorizations.map((authorization) => {
              const authorizationName = authorization.displayName;
              return (
                <DropdownMenuItem
                  key={authorization.id}
                  className="gap-2"
                  disabled={disabled || item.enabled === false}
                  onSelect={() => onAuthorize?.(item, authorization)}
                >
                  <ShieldCheck className="size-3.5 shrink-0" aria-hidden strokeWidth={1.75} />
                  <span>
                    {configuredAuthorizations.length === 1
                      ? t("marketplace.authorizationOptions")
                      : t("marketplace.authorizationOptionsFor", {
                          name: authorizationName,
                        })}
                  </span>
                </DropdownMenuItem>
              );
            })}
            <DropdownMenuItem className="gap-2" disabled={disabled} onSelect={onToggleEnabled}>
              <span>{item.enabled ? t("marketplace.disable") : t("marketplace.enable")}</span>
            </DropdownMenuItem>
          </div>
          <DropdownMenuSeparator />
          <div className={DESKTOP_OVERLAY_SHORT_LIST_PADDING}>
            <DropdownMenuItem
              variant="destructive"
              className="gap-2"
              disabled={disabled}
              onSelect={onRequestUninstall}
            >
              <Trash2 className="size-3.5 shrink-0" aria-hidden strokeWidth={1.75} />
              <span>{t("marketplace.uninstall")}</span>
            </DropdownMenuItem>
          </div>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
