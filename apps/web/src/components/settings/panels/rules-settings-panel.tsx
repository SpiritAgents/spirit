import { LoaderCircle } from "@spiritagent/icons/loader-circle";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { BookText, Sparkles } from "lucide-react";

import { InstructionLocationFields } from "@/components/settings/instruction-location-fields";
import { skillRootKindLabel } from "@/components/settings/skill-rule-labels";
import {
  SETTINGS_LIST_ITEM_ANCHOR_CLASS,
  settingsAnchorProps,
} from "@/components/settings/settings-anchor";
import { ruleSettingsItem } from "@/components/settings/settings-items";
import { SettingsListItemHeading } from "@/components/settings/settings-list-item-heading";
import type { SettingsViewProps } from "@/components/settings/types";
import { EmptyCard } from "@spiritagent/ui/empty";
import { Button } from "@spiritagent/ui/button";
import { RovingFocusGroup, RovingFocusItem } from "@spiritagent/ui/roving-focus-group";
import { AlertDialog } from "@spiritagent/ui/alert-dialog";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogFooterActions,
  DialogHeader,
  DialogTitle,
} from "@spiritagent/ui/dialog";
import { DesktopFormTextarea } from "@spiritagent/ui/desktop-form-field";
import { Label } from "@spiritagent/ui/label";
import { DESKTOP_SETTINGS_CARD_SURFACE } from "@/lib/desktop-chrome";
import { markdownToPlainText } from "@spiritagent/api/lib/markdown-plain-text";
import { cn } from "@spiritagent/ui/cn";
import type {
  CreateRuleRequest,
  DesktopRuleListItem,
  DesktopSkillRootKind,
} from "@spiritagent/api/types";
import { DESKTOP_PAGE_TITLE_CLASS } from "@/lib/desktop-typography";

function ruleLocationLabel(item: DesktopRuleListItem): string {
  return skillRootKindLabel(item.rootKind);
}

export function RulesSettingsPanel({
  snapshot,
  rulesBusy,
  apiReady,
  onCreateRule,
  onDeleteRule,
  onGenerateRuleNavigate,
}: Pick<
  SettingsViewProps,
  "snapshot" | "rulesBusy" | "apiReady" | "onCreateRule" | "onDeleteRule" | "onGenerateRuleNavigate"
>) {
  const { t } = useTranslation();
  const [addDialogOpen, setAddDialogOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<DesktopRuleListItem | null>(null);
  const [newDescription, setNewDescription] = useState("");
  const [createRootKind, setCreateRootKind] = useState<DesktopSkillRootKind>("user");

  const workspaceBindingDisabled = snapshot?.workspaceBinding === "none";
  const items = snapshot?.rulesList ?? [];

  const resetForm = () => {
    setNewDescription("");
    setCreateRootKind("user");
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <h1 className={DESKTOP_PAGE_TITLE_CLASS}>{t("settings.rules")}</h1>
          {workspaceBindingDisabled ? (
            <p className="text-xs text-muted-foreground">{t("app.noWorkspaceBindingHint")}</p>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {onGenerateRuleNavigate ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="shrink-0 gap-1.5"
              disabled={!apiReady}
              title={t("settings.generateRuleTooltip")}
              onClick={() => onGenerateRuleNavigate()}
            >
              <Sparkles className="size-3.5 shrink-0" aria-hidden strokeWidth={1.75} />
              {t("settings.generateRule")}
            </Button>
          ) : null}
          <Button
            type="button"
            size="sm"
            className="shrink-0"
            onClick={() => {
              resetForm();
              setAddDialogOpen(true);
            }}
            disabled={rulesBusy}
          >
            {t("settings.newRule")}
          </Button>
        </div>
      </div>

      {items.length === 0 ? (
        <EmptyCard
          className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center"
          icon={<BookText strokeWidth={1.75} />}
          title={t("settings.rulesEmpty")}
        />
      ) : (
        <RovingFocusGroup
          orientation="vertical"
          className={cn(DESKTOP_SETTINGS_CARD_SURFACE, "divide-y divide-settings-card-divider")}
        >
          {items.map((item) => {
            const { anchor, label } = ruleSettingsItem(item);
            return (
              <div
                key={item.id}
                {...settingsAnchorProps(anchor)}
                className={cn(
                  SETTINGS_LIST_ITEM_ANCHOR_CLASS,
                  "flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-start sm:justify-between sm:gap-4",
                )}
              >
                <div className={cn("min-w-0 flex-1 space-y-1", !item.enabled && "opacity-50")}>
                  <SettingsListItemHeading title={label} path={item.shortLabel} />
                  {item.previewExcerpt ? (
                    <p
                      className="truncate text-xs text-muted-foreground"
                      title={markdownToPlainText(item.previewExcerpt)}
                    >
                      {markdownToPlainText(item.previewExcerpt)}
                    </p>
                  ) : null}
                </div>
                <RovingFocusItem asChild tabStopId={item.id} focusable={!rulesBusy}>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    className="shrink-0 self-start sm:self-center"
                    disabled={rulesBusy}
                    aria-label={`${t("common.delete")} ${label}`}
                    onClick={() => setDeleteTarget(item)}
                  >
                    {t("common.delete")}
                  </Button>
                </RovingFocusItem>
              </div>
            );
          })}
        </RovingFocusGroup>
      )}

      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            setDeleteTarget(null);
          }
        }}
        title={t("settings.deleteRuleConfirmTitle", {
          name: deleteTarget ? ruleSettingsItem(deleteTarget).label : "",
        })}
        description={t("settings.deleteRuleConfirmDescription", {
          location: deleteTarget ? ruleLocationLabel(deleteTarget) : "",
        })}
        confirmLabel={t("common.delete")}
        cancelLabel={t("common.cancel")}
        busy={rulesBusy}
        onConfirm={async () => {
          const target = deleteTarget;
          if (!target) {
            return;
          }
          try {
            await onDeleteRule({ id: target.id });
            setDeleteTarget(null);
          } catch {
            /* runtimeError */
          }
        }}
      />

      <Dialog
        open={addDialogOpen}
        onOpenChange={(open) => {
          setAddDialogOpen(open);
          if (!open) {
            resetForm();
          }
        }}
      >
        <DialogContent className="sm:max-w-md" showCloseButton>
          <DialogHeader>
            <DialogTitle>{t("settings.newRule")}</DialogTitle>
          </DialogHeader>
          <div className="grid gap-3 py-1">
            <InstructionLocationFields
              idPrefix="new-rule-location"
              rootKind={createRootKind}
              onRootKindChange={setCreateRootKind}
              disabled={rulesBusy}
              workspaceDisabled={workspaceBindingDisabled}
            />
            <div className="grid gap-2">
              <Label htmlFor="new-rule-content">{t("settings.content")}</Label>
              <DesktopFormTextarea
                id="new-rule-content"
                value={newDescription}
                onChange={(e) => setNewDescription(e.target.value)}
                placeholder={t("settings.ruleDescPlaceholder")}
                autoComplete="off"
                className="min-h-24 resize-y"
                required
              />
            </div>
          </div>
          <DialogFooter>
            <DialogFooterActions>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setAddDialogOpen(false)}
                disabled={rulesBusy}
              >
                {t("common.cancel")}
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={rulesBusy || !newDescription.trim()}
                onClick={() => {
                  void (async () => {
                    try {
                      const payload: CreateRuleRequest = {
                        rootKind: createRootKind,
                        description: newDescription.trim(),
                      };
                      await onCreateRule(payload);
                      setAddDialogOpen(false);
                      resetForm();
                    } catch {
                      /* runtimeError */
                    }
                  })();
                }}
              >
                {rulesBusy ? (
                  <LoaderCircle className="size-4 animate-spin" strokeWidth={1.75} />
                ) : null}
                {t("common.create")}
              </Button>
            </DialogFooterActions>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
