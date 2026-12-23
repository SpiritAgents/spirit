import { LoaderCircle } from "@spiritagent/icons/loader-circle";
import { useEffect, useEffectEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { product } from "@spiritagent/product";

import { InstructionLocationFields } from "@/components/settings/instruction-location-fields";
import {
  SETTINGS_LIST_ITEM_ANCHOR_CLASS,
  settingsAnchorProps,
} from "@/components/settings/settings-anchor";
import { mcpServerSettingsItem } from "@/components/settings/settings-items";
import { SettingsListItemHeading } from "@/components/settings/settings-list-item-heading";
import type { SettingsViewProps } from "@/components/settings/types";
import { Spinner } from "@spiritagent/ui/spinner";
import { EmptyCard } from "@spiritagent/ui/empty";
import { Button } from "@spiritagent/ui/button";
import { Plug } from "lucide-react";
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
import { DesktopFormInput, DesktopFormTextarea } from "@spiritagent/ui/desktop-form-field";
import { Label } from "@spiritagent/ui/label";
import { DESKTOP_SETTINGS_CARD_SURFACE } from "@/lib/desktop-chrome";
import { formatMcpCapabilityCounts } from "@/lib/mcp-capability-counts";
import { cn } from "@spiritagent/ui/cn";
import i18n from "@/lib/i18n";
import { DESKTOP_EDITOR_TAB_CLASS, DESKTOP_PAGE_TITLE_CLASS } from "@/lib/desktop-typography";
import type {
  DeleteMcpServerRequest,
  DesktopMcpScope,
  DesktopMcpTransportType,
} from "@spiritagent/api/types";

function mcpTransportTypeLabel(type: DesktopMcpTransportType): string {
  return type === "http" ? "HTTP" : "Stdio";
}

function mcpMetadataLabel(type: DesktopMcpTransportType): string {
  return type === "http" ? "Headers" : i18n.t("settings.envVars");
}

function mcpEndpointLabel(type: DesktopMcpTransportType): string {
  return type === "http" ? "URL" : i18n.t("settings.command");
}

function mcpEndpointPlaceholder(type: DesktopMcpTransportType): string {
  return type === "http" ? i18n.t("settings.mcpUrlExample") : i18n.t("settings.mcpCommandExample");
}

function mcpMetadataPlaceholder(type: DesktopMcpTransportType): string {
  return type === "http"
    ? "Authorization: Bearer ${env:GITHUB_TOKEN}; X-Client: spirit"
    : "PATH=C:/Tools; NODE_ENV=production";
}

type McpServerRuntimeState = "connecting" | "connected" | "failed";

type McpServerRuntimeInfo = {
  state: McpServerRuntimeState;
  /** The server's advertised `serverInfo.title`, once inspection connects. */
  serverTitle?: string;
  counts?: {
    tools: number;
    resources: number;
    prompts: number;
  };
  errorMessage?: string;
};

function mcpCountsSummary(runtime?: McpServerRuntimeInfo): string | null {
  if (runtime?.state !== "connected") {
    return null;
  }
  return formatMcpCapabilityCounts(
    runtime.counts ?? {
      tools: 0,
      resources: 0,
      prompts: 0,
    },
  );
}

function McpServerRow({
  item,
  runtimeKey,
  mcpsBusy,
  onInspectMcpServer,
  onRequestDelete,
}: {
  item: NonNullable<SettingsViewProps["snapshot"]>["mcpServers"][number];
  runtimeKey: string;
  mcpsBusy: boolean;
  onInspectMcpServer: SettingsViewProps["onInspectMcpServer"];
  onRequestDelete: (target: DeleteMcpServerRequest) => void;
}) {
  const { t } = useTranslation();
  const [runtimeInfo, setRuntimeInfo] = useState<McpServerRuntimeInfo | null>(null);
  const inspectServer = useEffectEvent(onInspectMcpServer);

  useEffect(() => {
    if (!item.enabled) {
      return;
    }
    let cancelled = false;

    void (async () => {
      try {
        const inspection = await inspectServer(item.name);
        if (cancelled) {
          return;
        }
        setRuntimeInfo({
          state: "connected",
          ...(inspection.serverTitle?.trim() ? { serverTitle: inspection.serverTitle.trim() } : {}),
          counts: {
            tools: inspection.toolsCount,
            resources: inspection.resourcesCount,
            prompts: inspection.promptsCount,
          },
        });
      } catch (error) {
        if (cancelled) {
          return;
        }
        const errorMessage =
          error instanceof Error && error.message.trim() ? error.message.trim() : undefined;
        setRuntimeInfo({
          state: "failed",
          ...(errorMessage ? { errorMessage } : {}),
        });
      }
    })();

    return () => {
      cancelled = true;
      setRuntimeInfo(null);
    };
  }, [item.enabled, item.name]);

  const { anchor, label } = mcpServerSettingsItem(item);
  const runtime: McpServerRuntimeInfo | undefined = item.enabled
    ? (runtimeInfo ?? { state: "connecting" })
    : undefined;
  const countsSummary = mcpCountsSummary(runtime);
  const failureMessage =
    runtime?.state === "failed"
      ? runtime.errorMessage?.trim() || t("settings.mcpConnectionFailed")
      : null;

  return (
    <div
      {...settingsAnchorProps(anchor)}
      className={cn(
        SETTINGS_LIST_ITEM_ANCHOR_CLASS,
        "flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-start sm:justify-between sm:gap-4",
      )}
    >
      <div
        className={cn(
          "min-w-0 flex-1 space-y-1.5",
          (!item.enabled || runtime?.state === "failed") && "opacity-50",
        )}
      >
        <SettingsListItemHeading
          title={runtime?.serverTitle ?? label}
          path={item.scope === "user" ? "mcp.json" : `${product.workspaceDataFolderName}/mcp.json`}
          leading={
            runtime?.state === "connecting" ? (
              <Spinner
                className="size-3.5 shrink-0 text-muted-foreground"
                aria-label={t("settings.mcpConnecting")}
              />
            ) : undefined
          }
        />
        {countsSummary ? <p className="text-xs text-muted-foreground">{countsSummary}</p> : null}
        {failureMessage ? <p className="text-xs text-muted-foreground">{failureMessage}</p> : null}
      </div>
      <RovingFocusItem asChild tabStopId={runtimeKey} focusable={!mcpsBusy}>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="shrink-0 self-start sm:self-center"
          disabled={mcpsBusy}
          aria-label={`${t("common.delete")} ${item.name}`}
          onClick={() => onRequestDelete({ name: item.name, scope: item.scope })}
        >
          {t("common.delete")}
        </Button>
      </RovingFocusItem>
    </div>
  );
}

export function McpsSettingsPanel({
  snapshot,
  mcpsBusy,
  onAddMcpServer,
  onDeleteMcpServer,
  onInspectMcpServer,
}: Pick<
  SettingsViewProps,
  "snapshot" | "mcpsBusy" | "onAddMcpServer" | "onDeleteMcpServer" | "onInspectMcpServer"
>) {
  const { t } = useTranslation();
  const workspaceBindingDisabled = snapshot?.workspaceBinding === "none";
  const [addDialogOpen, setAddDialogOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<DeleteMcpServerRequest | null>(null);
  const [createScope, setCreateScope] = useState<DesktopMcpScope>(
    workspaceBindingDisabled ? "user" : "workspace",
  );
  const [transportType, setTransportType] = useState<DesktopMcpTransportType>("stdio");
  const [newName, setNewName] = useState("");
  const [newEndpoint, setNewEndpoint] = useState("");
  const [newMetadata, setNewMetadata] = useState("");

  const items = snapshot?.mcpServers ?? [];

  const resetForm = () => {
    setCreateScope(workspaceBindingDisabled ? "user" : "workspace");
    setTransportType("stdio");
    setNewName("");
    setNewEndpoint("");
    setNewMetadata("");
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <h1 className={DESKTOP_PAGE_TITLE_CLASS}>{t("settings.mcps")}</h1>
          {workspaceBindingDisabled ? (
            <p className="text-xs text-muted-foreground">{t("app.noWorkspaceBindingHint")}</p>
          ) : null}
        </div>
        <Button
          type="button"
          size="sm"
          className="shrink-0"
          onClick={() => {
            resetForm();
            setAddDialogOpen(true);
          }}
          disabled={mcpsBusy}
        >
          {t("settings.addMcp")}
        </Button>
      </div>

      {items.length === 0 ? (
        <EmptyCard
          className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center"
          icon={<Plug strokeWidth={1.75} />}
          title={t("settings.mcpsEmpty")}
        />
      ) : (
        <RovingFocusGroup
          orientation="vertical"
          className={cn(DESKTOP_SETTINGS_CARD_SURFACE, "divide-y divide-settings-card-divider")}
        >
          {items.map((item) => {
            const runtimeKey = `${item.scope}:${item.name}`;
            return (
              <McpServerRow
                key={runtimeKey}
                item={item}
                runtimeKey={runtimeKey}
                mcpsBusy={mcpsBusy}
                onInspectMcpServer={onInspectMcpServer}
                onRequestDelete={setDeleteTarget}
              />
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
        title={t("settings.deleteMcpConfirmTitle", { name: deleteTarget?.name ?? "" })}
        description={t("settings.deleteMcpConfirmDescription")}
        confirmLabel={t("common.delete")}
        cancelLabel={t("common.cancel")}
        busy={mcpsBusy}
        onConfirm={async () => {
          const target = deleteTarget;
          if (!target) {
            return;
          }
          try {
            await onDeleteMcpServer(target);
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
        <DialogContent className="sm:max-w-lg" showCloseButton>
          <DialogHeader>
            <DialogTitle>{t("settings.addMcp")}</DialogTitle>
          </DialogHeader>
          <div className="grid gap-3 py-1">
            <InstructionLocationFields
              idPrefix="new-mcp-location"
              rootKind={createScope === "user" ? "user" : "workspaceSpirit"}
              onRootKindChange={(rootKind) =>
                setCreateScope(rootKind === "user" ? "user" : "workspace")
              }
              disabled={mcpsBusy}
              workspaceDisabled={workspaceBindingDisabled}
              includeGeneric={false}
            />
            <div className="grid gap-2">
              <Label>{t("settings.transportType")}</Label>
              <RovingFocusGroup
                asChild
                orientation="horizontal"
                loop
                defaultCurrentTabStopId={transportType}
              >
                <div
                  role="tablist"
                  aria-label={t("settings.transportType")}
                  className="inline-flex h-9 shrink-0 rounded-lg border border-border/40 bg-muted/30 p-0.5"
                >
                  {(["stdio", "http"] as const).map((value) => (
                    <RovingFocusItem
                      asChild
                      key={value}
                      tabStopId={value}
                      active={transportType === value}
                      focusable={!mcpsBusy}
                    >
                      <button
                        type="button"
                        role="tab"
                        aria-selected={transportType === value}
                        className={cn(
                          DESKTOP_EDITOR_TAB_CLASS,
                          transportType === value
                            ? "bg-background text-foreground shadow-sm"
                            : "text-muted-foreground hover:text-chrome-emphasis",
                        )}
                        disabled={mcpsBusy}
                        onClick={() => setTransportType(value)}
                      >
                        {mcpTransportTypeLabel(value)}
                      </button>
                    </RovingFocusItem>
                  ))}
                </div>
              </RovingFocusGroup>
            </div>

            <div className="grid gap-2">
              <Label htmlFor="new-mcp-name">{t("settings.name")}</Label>
              <DesktopFormInput
                id="new-mcp-name"
                value={newName}
                onChange={(event) => setNewName(event.target.value)}
                placeholder={t("settings.mcpNamePlaceholder")}
                autoComplete="off"
              />
            </div>

            <div className="grid gap-2">
              <Label htmlFor="new-mcp-endpoint">{mcpEndpointLabel(transportType)}</Label>
              <DesktopFormInput
                id="new-mcp-endpoint"
                value={newEndpoint}
                onChange={(event) => setNewEndpoint(event.target.value)}
                placeholder={mcpEndpointPlaceholder(transportType)}
                autoComplete="off"
              />
            </div>

            <div className="grid gap-2">
              <Label htmlFor="new-mcp-metadata">{mcpMetadataLabel(transportType)}</Label>
              <DesktopFormTextarea
                id="new-mcp-metadata"
                value={newMetadata}
                onChange={(event) => setNewMetadata(event.target.value)}
                placeholder={mcpMetadataPlaceholder(transportType)}
                className="min-h-24"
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
                disabled={mcpsBusy}
              >
                {t("common.cancel")}
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={mcpsBusy || !newName.trim() || !newEndpoint.trim()}
                onClick={() => {
                  void (async () => {
                    try {
                      await onAddMcpServer({
                        name: newName,
                        scope: createScope,
                        transportType,
                        endpoint: newEndpoint,
                        metadata: newMetadata,
                      });
                      setAddDialogOpen(false);
                      resetForm();
                    } catch {
                      /* runtimeError */
                    }
                  })();
                }}
              >
                {mcpsBusy ? (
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
