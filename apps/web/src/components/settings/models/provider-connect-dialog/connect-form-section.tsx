import { LoaderCircle } from "@spiritagent/icons/loader-circle";
import { useTranslation } from "react-i18next";

import { Button } from "@spiritagent/ui/button";
import { DesktopFormInput } from "@spiritagent/ui/desktop-form-field";
import { DialogFooter, DialogFooterActions } from "@spiritagent/ui/dialog";
import { Label } from "@spiritagent/ui/label";
import { ScrollArea } from "@spiritagent/ui/scroll-area";
import { SelectField } from "@spiritagent/ui/virtual-select";
import { Switch } from "@spiritagent/ui/switch";
import { Textarea } from "@spiritagent/ui/textarea";
import {
  DESKTOP_FORM_FIELD_TRIGGER_INNER,
  DESKTOP_FORM_FIELD_TRIGGER_SHELL,
} from "@/lib/desktop-chrome";
import { resolveConnectFormText, type ConnectFormFieldDto } from "@/lib/provider-model-profiles";

type ConnectFormFieldProps = {
  providerId: string;
  field: ConnectFormFieldDto;
  value: string | boolean | undefined;
  disabled: boolean;
  onChange: (key: string, nextValue: string | boolean) => void;
};

export function ConnectFormSelect({
  id,
  field,
  value,
  disabled,
  onValueChange,
}: {
  id: string;
  field: ConnectFormFieldDto;
  value: string;
  disabled: boolean;
  onValueChange: (value: string) => void;
}) {
  return (
    <div className={DESKTOP_FORM_FIELD_TRIGGER_SHELL}>
      <SelectField
        id={id}
        aria-label={resolveConnectFormText(field.label) || field.key}
        value={value}
        disabled={disabled}
        onValueChange={onValueChange}
        className={DESKTOP_FORM_FIELD_TRIGGER_INNER}
        items={(field.options ?? []).map((option) => ({
          value: option.value,
          label: resolveConnectFormText(option.label) || option.value,
        }))}
      />
    </div>
  );
}

function ConnectFormField({ providerId, field, value, disabled, onChange }: ConnectFormFieldProps) {
  const fieldId = `connect-field-${providerId}-${field.key}`;
  const label = resolveConnectFormText(field.label) || field.key;
  const placeholder = resolveConnectFormText(field.placeholder);

  const header = (
    <div className="flex items-center gap-0.5">
      <Label htmlFor={fieldId}>{label}</Label>
      {field.required ? (
        <span aria-hidden="true" className="text-xs text-muted-foreground">
          *
        </span>
      ) : null}
    </div>
  );

  if (field.kind === "boolean") {
    return (
      <div className="flex items-center justify-between gap-4 rounded-lg border border-dialog-panel-border px-3 py-2.5">
        <div className="min-w-0">{header}</div>
        <Switch
          id={fieldId}
          checked={value === true}
          disabled={disabled}
          onCheckedChange={(checked) => onChange(field.key, checked === true)}
        />
      </div>
    );
  }

  if (field.kind === "select") {
    const options = field.options ?? [];
    const stringValue = typeof value === "string" ? value : (options[0]?.value ?? "");
    return (
      <div className="grid gap-1.5">
        {header}
        <ConnectFormSelect
          id={fieldId}
          field={field}
          value={stringValue}
          disabled={disabled}
          onValueChange={(next) => onChange(field.key, next)}
        />
      </div>
    );
  }

  if (field.kind === "text") {
    return (
      <div className="grid gap-1.5">
        {header}
        <Textarea
          id={fieldId}
          rows={4}
          value={typeof value === "string" ? value : ""}
          disabled={disabled}
          placeholder={placeholder || undefined}
          onChange={(event) => onChange(field.key, event.target.value)}
        />
      </div>
    );
  }

  const inputType =
    field.kind === "secret"
      ? "password"
      : field.kind === "number"
        ? "number"
        : field.kind === "url"
          ? "url"
          : "text";

  return (
    <div className="grid gap-1.5">
      {header}
      <DesktopFormInput
        id={fieldId}
        type={inputType}
        value={typeof value === "string" ? value : ""}
        disabled={disabled}
        placeholder={placeholder || undefined}
        autoComplete="off"
        onChange={(event) => onChange(field.key, event.target.value)}
      />
    </div>
  );
}

type ConnectFormSectionProps = {
  providerId: string;
  visibleFields: readonly ConnectFormFieldDto[];
  formValues: Record<string, string | boolean>;
  hasAuthorization: boolean;
  isBusy: boolean;
  canSubmitForm: boolean;
  errorMessage: string;
  onFieldChange: (key: string, nextValue: string | boolean) => void;
  onCancel: () => void;
  onSubmit: () => void;
};

export function ConnectFormSection({
  providerId,
  visibleFields,
  formValues,
  hasAuthorization,
  isBusy,
  canSubmitForm,
  errorMessage,
  onFieldChange,
  onCancel,
  onSubmit,
}: ConnectFormSectionProps) {
  const { t } = useTranslation();

  return (
    <>
      <ScrollArea
        overscroll="contain"
        className="max-h-[min(28rem,calc(100dvh-14rem))]"
        type="hover"
      >
        <div className="grid gap-4 py-1 pe-1">
          {visibleFields.map((field) => (
            <ConnectFormField
              key={field.key}
              providerId={providerId}
              field={field}
              value={formValues[field.key]}
              disabled={isBusy}
              onChange={onFieldChange}
            />
          ))}
          {errorMessage ? (
            <p role="alert" className="text-xs leading-5 text-destructive">
              {errorMessage}
            </p>
          ) : null}
        </div>
      </ScrollArea>
      <DialogFooter>
        <DialogFooterActions>
          <Button type="button" variant="outline" size="sm" disabled={isBusy} onClick={onCancel}>
            {t("common.cancel")}
          </Button>
          <Button type="button" size="sm" disabled={isBusy || !canSubmitForm} onClick={onSubmit}>
            {isBusy ? <LoaderCircle className="size-4 animate-spin" strokeWidth={1.75} /> : null}
            {hasAuthorization ? t("common.next") : t("settings.connectProvider")}
          </Button>
        </DialogFooterActions>
      </DialogFooter>
    </>
  );
}
