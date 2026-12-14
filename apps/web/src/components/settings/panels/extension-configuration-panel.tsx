import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { SettingsRow } from "@/components/settings/settings-row";
import { Button } from "@spiritagent/ui/button";
import { DesktopFormInput } from "@spiritagent/ui/desktop-form-field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@spiritagent/ui/select";
import { Switch } from "@spiritagent/ui/switch";
import type {
  DesktopExtensionListItem,
  UpdateExtensionSettingsRequest,
} from "@spiritagent/api/types";
import { DESKTOP_SETTINGS_CARD_SURFACE } from "@/lib/desktop-chrome";
import { DESKTOP_PAGE_TITLE_CLASS } from "@/lib/desktop-typography";
import { cn } from "@spiritagent/ui/cn";

function formatSettingValue(value: string | boolean | number | null | undefined): string {
  return value === undefined || value === null ? "" : String(value);
}

export function ExtensionConfigurationPanel({
  item,
  extensionsBusy,
  onUpdateExtensionSettings,
}: {
  item: DesktopExtensionListItem;
  extensionsBusy: boolean;
  onUpdateExtensionSettings: (request: UpdateExtensionSettingsRequest) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [settingDrafts, setSettingDrafts] = useState<Record<string, string>>({});
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [savingFieldKey, setSavingFieldKey] = useState<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const settingDraftKey = (extensionId: string, key: string) => `${extensionId}::setting::${key}`;

  const clearSettingDraft = (fieldKey: string, expectedRaw?: string) => {
    setSettingDrafts((current) => {
      if (!(fieldKey in current)) {
        return current;
      }
      if (expectedRaw !== undefined && current[fieldKey] !== expectedRaw) {
        return current;
      }
      const next = { ...current };
      delete next[fieldKey];
      return next;
    });
  };

  const clearFieldError = (fieldKey: string) => {
    setFieldErrors((current) => {
      if (!(fieldKey in current)) {
        return current;
      }
      const next = { ...current };
      delete next[fieldKey];
      return next;
    });
  };

  const setFieldError = (fieldKey: string, message: string) => {
    setFieldErrors((current) => ({
      ...current,
      [fieldKey]: message,
    }));
  };

  const updateSettingDraft = (extensionId: string, key: string, value: string) => {
    const fieldKey = settingDraftKey(extensionId, key);
    setSettingDrafts((current) => ({
      ...current,
      [fieldKey]: value,
    }));
    clearFieldError(fieldKey);
  };

  const persistSetting = async (
    fieldKey: string,
    key: string,
    value: string | number | boolean | null,
    options?: { clearDraftRaw?: string },
  ) => {
    setSavingFieldKey(fieldKey);
    clearFieldError(fieldKey);
    try {
      await onUpdateExtensionSettings({
        id: item.id,
        values: { [key]: value },
      });
      if (mountedRef.current && options?.clearDraftRaw !== undefined) {
        clearSettingDraft(fieldKey, options.clearDraftRaw);
      }
    } catch (error) {
      if (mountedRef.current) {
        const message =
          error instanceof Error && error.message.trim().length > 0
            ? error.message.trim()
            : t("settings.extensionSettingSaveFailed");
        setFieldError(fieldKey, message);
      }
    } finally {
      if (mountedRef.current) {
        setSavingFieldKey((current) => (current === fieldKey ? null : current));
      }
    }
  };

  const isBusy = extensionsBusy || savingFieldKey !== null;
  const hasSettings = Boolean(item.settingsSchema?.length);

  return (
    <div className="space-y-5">
      <div className="space-y-1">
        <h1 className={DESKTOP_PAGE_TITLE_CLASS}>
          {item.desktopSettingsPage?.title ?? item.displayName}
        </h1>
        <p className="text-sm text-muted-foreground">
          {item.description ?? t("settings.extensionSettingsDescription", { id: item.id })}
        </p>
      </div>

      {!hasSettings ? (
        <div
          className={cn(
            DESKTOP_SETTINGS_CARD_SURFACE,
            "px-4 py-10 text-center text-sm text-muted-foreground",
          )}
        >
          {t("settings.noExtensionSettings")}
        </div>
      ) : (
        <div
          className={cn(
            DESKTOP_SETTINGS_CARD_SURFACE,
            "divide-y divide-settings-card-divider px-4 sm:px-5",
          )}
        >
          {item.settingsSchema?.map((setting) => {
            const fieldKey = settingDraftKey(item.id, setting.key);
            const errorId = `${fieldKey}::error`;
            const fieldError = fieldErrors[fieldKey];
            const persistedText = formatSettingValue(
              item.settingsValues?.[setting.key] ?? setting.defaultValue,
            );
            const hasDraft = Object.prototype.hasOwnProperty.call(settingDrafts, fieldKey);
            const currentText = hasDraft ? settingDrafts[fieldKey] : persistedText;

            if (setting.type === "boolean") {
              const checked = Boolean(
                item.settingsValues?.[setting.key] ?? setting.defaultValue ?? false,
              );
              return (
                <SettingsRow
                  key={fieldKey}
                  label={setting.title}
                  description={setting.description}
                  htmlFor={fieldKey}
                >
                  <div className="flex flex-col items-end gap-1">
                    <Switch
                      id={fieldKey}
                      checked={checked}
                      disabled={isBusy}
                      aria-describedby={fieldError ? errorId : undefined}
                      onCheckedChange={(value) => {
                        void persistSetting(fieldKey, setting.key, value === true);
                      }}
                    />
                    {fieldError ? (
                      <p id={errorId} role="alert" className="text-xs text-muted-foreground">
                        {fieldError}
                      </p>
                    ) : null}
                  </div>
                </SettingsRow>
              );
            }

            if (setting.type === "select") {
              const selected = currentText || String(setting.defaultValue ?? "");
              return (
                <SettingsRow
                  key={fieldKey}
                  label={setting.title}
                  description={setting.description}
                  htmlFor={fieldKey}
                >
                  <div className="flex w-full flex-col gap-1 sm:min-w-[14rem]">
                    <Select
                      value={selected}
                      onValueChange={(value) => {
                        void persistSetting(fieldKey, setting.key, value || null);
                      }}
                      disabled={isBusy}
                    >
                      <SelectTrigger
                        id={fieldKey}
                        className="w-full sm:min-w-[14rem]"
                        aria-describedby={fieldError ? errorId : undefined}
                      >
                        <SelectValue placeholder={setting.placeholder ?? setting.title} />
                      </SelectTrigger>
                      <SelectContent>
                        {setting.options?.map((option) => (
                          <SelectItem key={`${fieldKey}:${option.value}`} value={option.value}>
                            {option.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {fieldError ? (
                      <p id={errorId} role="alert" className="text-xs text-muted-foreground">
                        {fieldError}
                      </p>
                    ) : null}
                  </div>
                </SettingsRow>
              );
            }

            const isDirty = hasDraft && currentText !== persistedText;
            const handleSaveTextOrNumber = () => {
              if (isBusy || !isDirty) {
                return;
              }
              const raw = currentText;
              const trimmed = raw.trim();
              let value: string | number | null;
              if (setting.type === "number") {
                if (trimmed.length === 0) {
                  value = null;
                } else {
                  const parsed = Number(trimmed);
                  if (!Number.isFinite(parsed)) {
                    setFieldError(fieldKey, t("settings.extensionNumberInvalid"));
                    return;
                  }
                  value = parsed;
                }
              } else {
                value = trimmed.length === 0 ? null : raw;
              }
              void persistSetting(fieldKey, setting.key, value, { clearDraftRaw: raw });
            };

            return (
              <SettingsRow
                key={fieldKey}
                label={setting.title}
                description={setting.description}
                htmlFor={fieldKey}
              >
                <div className="flex w-full flex-col gap-1 sm:max-w-md">
                  <div className="flex w-full gap-2">
                    <DesktopFormInput
                      id={fieldKey}
                      shellClassName="min-w-0 flex-1"
                      value={currentText}
                      disabled={isBusy}
                      type="text"
                      inputMode={setting.type === "number" ? "decimal" : undefined}
                      aria-invalid={fieldError ? true : undefined}
                      aria-describedby={fieldError ? errorId : undefined}
                      placeholder={setting.placeholder ?? setting.title}
                      onChange={(event) =>
                        updateSettingDraft(item.id, setting.key, event.target.value)
                      }
                      onKeyDown={(event) => {
                        if (
                          event.defaultPrevented ||
                          event.nativeEvent.isComposing ||
                          event.keyCode === 229 ||
                          event.ctrlKey ||
                          event.metaKey ||
                          event.altKey ||
                          event.shiftKey
                        ) {
                          return;
                        }
                        if (event.key === "Enter") {
                          event.preventDefault();
                          handleSaveTextOrNumber();
                        } else if (event.key === "Escape" && (hasDraft || fieldError)) {
                          event.preventDefault();
                          clearSettingDraft(fieldKey);
                          clearFieldError(fieldKey);
                        }
                      }}
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={isBusy || !isDirty}
                      onClick={handleSaveTextOrNumber}
                    >
                      {t("common.save")}
                    </Button>
                  </div>
                  {fieldError ? (
                    <p id={errorId} role="alert" className="text-xs text-muted-foreground">
                      {fieldError}
                    </p>
                  ) : null}
                </div>
              </SettingsRow>
            );
          })}
        </div>
      )}
    </div>
  );
}
