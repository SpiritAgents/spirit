import { CircleHelp, Globe } from "lucide-react";
import { useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  SETTINGS_LIST_ITEM_ANCHOR_CLASS,
  settingsAnchorProps,
} from "@/components/settings/settings-anchor";
import { deviceSettingsItem, settingsItem } from "@/components/settings/settings-items";
import { SettingsRow } from "@/components/settings/settings-row";
import type { SettingsViewProps } from "@/components/settings/types";
import { AlertDialog } from "@spiritagent/ui/alert-dialog";
import { Button } from "@spiritagent/ui/button";
import { RovingFocusGroup, RovingFocusItem } from "@spiritagent/ui/roving-focus-group";
import { DesktopFormInput } from "@spiritagent/ui/desktop-form-field";
import { runAfterOverlayClose } from "@spiritagent/ui/overlay-motion";
import { Switch } from "@spiritagent/ui/switch";
import {
  DESKTOP_SETTINGS_CARD_SURFACE,
  DESKTOP_SETTINGS_INSET_DIVIDERS,
} from "@/lib/desktop-chrome";
import { formatRelativeTime } from "@spiritagent/ui/rendering/format-relative-time";
import {
  DESKTOP_LIST_ITEM_PRIMARY_CLASS,
  DESKTOP_PAGE_TITLE_CLASS,
} from "@/lib/desktop-typography";
import { cn } from "@spiritagent/ui/cn";
import { inferRemoteControlClientKind } from "@spiritagent/remote-control/presentation";
import { RemoteControlPairingDialogs } from "@/components/settings/panels/remote-control-pairing-dialogs";
import type { RemoteControlEnrollment } from "@spiritagent/remote-control";

function parseListenPort(draft: string): number | null {
  const trimmed = draft.trim();
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }
  const port = Number.parseInt(trimmed, 10);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return null;
  }
  return port;
}

export function RemoteControlPanel({
  settings,
  snapshot,
  onSavePatch,
  onPairRemoteControl,
  onApproveRemoteControlPairing,
  onRejectRemoteControlPairing,
  onCancelRemoteControlPairing,
  onRevokeRemoteControlDevice,
}: Pick<
  SettingsViewProps,
  | "settings"
  | "snapshot"
  | "onSavePatch"
  | "onPairRemoteControl"
  | "onApproveRemoteControlPairing"
  | "onRejectRemoteControlPairing"
  | "onCancelRemoteControlPairing"
  | "onRevokeRemoteControlDevice"
>) {
  const { t, i18n } = useTranslation();
  const remoteControl = snapshot?.remoteControl;
  const devices = remoteControl?.devices ?? [];
  const [hostDraft, setHostDraft] = useState(settings.webHostHost);
  const [portDraft, setPortDraft] = useState(String(settings.webHostPort));
  const [hostError, setHostError] = useState<string | null>(null);
  const [portError, setPortError] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string>();
  const [revokeTarget, setRevokeTarget] = useState<{ id: string; name: string } | null>(null);
  const [revokeDialogOpen, setRevokeDialogOpen] = useState(false);
  const revokeDialogOpenRef = useRef(false);
  const [pairingStage, setPairingStage] = useState<"intro" | "qr" | null>(null);
  const [enrollment, setEnrollment] = useState<RemoteControlEnrollment | null>(null);
  const [pairingBusy, setPairingBusy] = useState(false);

  const openRevokeDialog = useCallback((target: { id: string; name: string }) => {
    revokeDialogOpenRef.current = true;
    setRevokeTarget(target);
    setRevokeDialogOpen(true);
  }, []);

  const dismissRevokeDialog = useCallback(() => {
    revokeDialogOpenRef.current = false;
    setRevokeDialogOpen(false);
    runAfterOverlayClose(() => {
      if (!revokeDialogOpenRef.current) {
        setRevokeTarget(null);
      }
    });
  }, []);

  const commitHostDraft = () => {
    const next = hostDraft.trim();
    if (!next) {
      setHostError(t("settings.listenAddressInvalid"));
      return;
    }
    setHostError(null);
    if (next !== hostDraft) {
      setHostDraft(next);
    }
    if (next !== settings.webHostHost) {
      void onSavePatch({ webHostHost: next });
    }
  };

  const commitPortDraft = () => {
    const port = parseListenPort(portDraft);
    if (port === null) {
      setPortError(t("settings.listenPortInvalid"));
      return;
    }
    setPortError(null);
    const normalized = String(port);
    if (normalized !== portDraft) {
      setPortDraft(normalized);
    }
    if (port !== settings.webHostPort) {
      void onSavePatch({ webHostPort: port });
    }
  };

  const beginPairing = async () => {
    if (!onPairRemoteControl) return;
    setPairingBusy(true);
    try {
      const origin =
        remoteControl?.status.url ?? `http://${settings.webHostHost}:${settings.webHostPort}`;
      const next = await onPairRemoteControl({ origin, output: "svg" });
      setEnrollment(next);
      setPairingStage("qr");
    } catch {
      // The runtime exposes the pairing error without changing the dialog state.
    } finally {
      setPairingBusy(false);
    }
  };

  const cancelPairing = (pairingId: string) => {
    void onCancelRemoteControlPairing?.(pairingId).finally(() => {
      setPairingStage(null);
      setEnrollment(null);
    });
  };

  const rejectPairing = (pairingId: string) => {
    if (!onRejectRemoteControlPairing) return;
    setPairingBusy(true);
    void onRejectRemoteControlPairing(pairingId)
      .then(setEnrollment)
      .catch(() => {})
      .finally(() => setPairingBusy(false));
  };

  const approvePairing = (pairingId: string) => {
    if (!onApproveRemoteControlPairing) return;
    setPairingBusy(true);
    void onApproveRemoteControlPairing(pairingId)
      .then(() => {
        setPairingStage(null);
        setEnrollment(null);
      })
      .catch(() => {})
      .finally(() => setPairingBusy(false));
  };

  const [previousHost, setPreviousHost] = useState(settings.webHostHost);
  const [previousPort, setPreviousPort] = useState(settings.webHostPort);
  const [previousEnabled, setPreviousEnabled] = useState(settings.webHostEnabled);
  if (previousHost !== settings.webHostHost) {
    setPreviousHost(settings.webHostHost);
    setHostDraft(settings.webHostHost);
    setHostError(null);
  }
  if (previousPort !== settings.webHostPort) {
    setPreviousPort(settings.webHostPort);
    setPortDraft(String(settings.webHostPort));
    setPortError(null);
  }
  if (previousEnabled !== settings.webHostEnabled) {
    setPreviousEnabled(settings.webHostEnabled);
    if (!settings.webHostEnabled) {
      setHostDraft(settings.webHostHost);
      setPortDraft(String(settings.webHostPort));
      setHostError(null);
      setPortError(null);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-3">
        <h1 className={DESKTOP_PAGE_TITLE_CLASS}>{t("settings.remoteControl")}</h1>
        <Button
          type="button"
          size="sm"
          disabled={!onPairRemoteControl || pairingBusy}
          onClick={() => {
            if (snapshot?.remoteControl.config.hasCompletedPairing) {
              void beginPairing();
            } else {
              setPairingStage("intro");
            }
          }}
        >
          {t("app.pair")}
        </Button>
      </div>

      <div
        className={cn(
          DESKTOP_SETTINGS_CARD_SURFACE,
          "divide-y divide-settings-card-divider px-4 sm:px-5",
        )}
      >
        <SettingsRow
          {...settingsItem("remoteControl", t)}
          description={t("settings.remoteControlDescription")}
          htmlFor="settings-remote-control-enabled"
        >
          <Switch
            id="settings-remote-control-enabled"
            checked={settings.webHostEnabled}
            onCheckedChange={(value) => void onSavePatch({ webHostEnabled: value === true })}
          />
        </SettingsRow>
        <SettingsRow {...settingsItem("listenAddress", t)} htmlFor="settings-remote-control-host">
          <div className="flex w-full flex-col gap-1 sm:items-end">
            <DesktopFormInput
              id="settings-remote-control-host"
              className="sm:text-end"
              value={hostDraft}
              aria-invalid={hostError ? true : undefined}
              aria-describedby={hostError ? "settings-remote-control-host-error" : undefined}
              onChange={(event) => {
                setHostDraft(event.target.value);
                if (hostError) {
                  setHostError(null);
                }
              }}
              onBlur={commitHostDraft}
              onKeyDown={(event) => {
                if (
                  event.defaultPrevented ||
                  event.nativeEvent.isComposing ||
                  event.nativeEvent.keyCode === 229 ||
                  event.ctrlKey ||
                  event.metaKey ||
                  event.altKey ||
                  event.shiftKey
                ) {
                  return;
                }
                if (event.key === "Enter") {
                  event.preventDefault();
                  commitHostDraft();
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  setHostDraft(settings.webHostHost);
                  setHostError(null);
                }
              }}
              disabled={!settings.webHostEnabled}
              placeholder="127.0.0.1"
            />
            {hostError ? (
              <p
                id="settings-remote-control-host-error"
                role="alert"
                className="text-xs text-muted-foreground sm:text-end"
              >
                {hostError}
              </p>
            ) : null}
          </div>
        </SettingsRow>
        <SettingsRow {...settingsItem("listenPort", t)} htmlFor="settings-remote-control-port">
          <div className="flex w-full flex-col gap-1 sm:items-end">
            <DesktopFormInput
              id="settings-remote-control-port"
              className="sm:text-end"
              type="number"
              min={1}
              max={65535}
              value={portDraft}
              aria-invalid={portError ? true : undefined}
              aria-describedby={portError ? "settings-remote-control-port-error" : undefined}
              onChange={(event) => {
                setPortDraft(event.target.value);
                if (portError) {
                  setPortError(null);
                }
              }}
              onBlur={commitPortDraft}
              onKeyDown={(event) => {
                if (
                  event.defaultPrevented ||
                  event.nativeEvent.isComposing ||
                  event.nativeEvent.keyCode === 229 ||
                  event.ctrlKey ||
                  event.metaKey ||
                  event.altKey ||
                  event.shiftKey
                ) {
                  return;
                }
                if (event.key === "Enter") {
                  event.preventDefault();
                  commitPortDraft();
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  setPortDraft(String(settings.webHostPort));
                  setPortError(null);
                }
              }}
              disabled={!settings.webHostEnabled}
              placeholder="7788"
            />
            {portError ? (
              <p
                id="settings-remote-control-port-error"
                role="alert"
                className="text-xs text-muted-foreground sm:text-end"
              >
                {portError}
              </p>
            ) : null}
          </div>
        </SettingsRow>
      </div>

      <section className="space-y-3" aria-labelledby="remote-control-devices-title">
        <p id="remote-control-devices-title" className="text-xs text-muted-foreground">
          {t("settings.devices")}
        </p>
        <RovingFocusGroup
          orientation="vertical"
          className={cn(DESKTOP_SETTINGS_CARD_SURFACE, DESKTOP_SETTINGS_INSET_DIVIDERS)}
        >
          {devices.length === 0 ? (
            <p className="px-4 py-8 text-center text-sm text-muted-foreground sm:px-5">
              {t("settings.noDevices")}
            </p>
          ) : (
            devices.map((device) => {
              const isBrowser = inferRemoteControlClientKind(device.lastUserAgent) === "browser";
              const Icon = isBrowser ? Globe : CircleHelp;
              const { anchor, label: displayName } = deviceSettingsItem(device, i18n.language);
              const lastUsed = device.lastConnectedAt
                ? t("settings.deviceLastUsed", {
                    time: formatRelativeTime(device.lastConnectedAt, i18n.language),
                  })
                : t("settings.deviceNeverUsed");
              return (
                <div
                  key={device.id}
                  {...settingsAnchorProps(anchor)}
                  className={cn(
                    SETTINGS_LIST_ITEM_ANCHOR_CLASS,
                    "flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-5",
                  )}
                >
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <Icon
                      className="size-4 shrink-0 text-foreground"
                      aria-hidden
                      strokeWidth={1.75}
                    />
                    <div className="min-w-0 space-y-1">
                      <p className={DESKTOP_LIST_ITEM_PRIMARY_CLASS}>{displayName}</p>
                      <p className="text-xs text-muted-foreground">{lastUsed}</p>
                    </div>
                  </div>
                  <RovingFocusItem
                    asChild
                    tabStopId={device.id}
                    focusable={revokingId !== device.id && Boolean(onRevokeRemoteControlDevice)}
                  >
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      className="shrink-0"
                      disabled={revokingId === device.id || !onRevokeRemoteControlDevice}
                      onClick={() => openRevokeDialog({ id: device.id, name: displayName })}
                    >
                      {t("settings.revokeAccess")}
                    </Button>
                  </RovingFocusItem>
                </div>
              );
            })
          )}
        </RovingFocusGroup>
      </section>
      <AlertDialog
        open={revokeDialogOpen}
        onOpenChange={(open) => {
          if (open) {
            revokeDialogOpenRef.current = true;
            setRevokeDialogOpen(true);
          } else if (!revokingId) {
            dismissRevokeDialog();
          }
        }}
        title={t("settings.revokeDeviceConfirmTitle", { name: revokeTarget?.name ?? "" })}
        description={t("settings.revokeDeviceConfirmDescription")}
        confirmLabel={t("settings.revokeAccess")}
        cancelLabel={t("common.cancel")}
        busy={Boolean(revokingId)}
        onConfirm={async () => {
          const target = revokeTarget;
          if (!target || !onRevokeRemoteControlDevice) {
            return;
          }
          setRevokingId(target.id);
          try {
            await onRevokeRemoteControlDevice(target.id);
            dismissRevokeDialog();
          } catch {
            // Keep dialog open; runtime surfaces the error.
          } finally {
            setRevokingId(undefined);
          }
        }}
      />
      <RemoteControlPairingDialogs
        stage={pairingStage}
        enrollment={enrollment}
        pending={remoteControl?.pendingPairing}
        busy={pairingBusy}
        onDismissIntro={() => setPairingStage(null)}
        onContinue={() => void beginPairing()}
        onCancel={cancelPairing}
        onApprove={approvePairing}
        onReject={rejectPairing}
      />
    </div>
  );
}
