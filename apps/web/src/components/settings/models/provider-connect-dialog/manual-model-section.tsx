import { LoaderCircle } from "@spiritagent/icons/loader-circle";
import { X } from "@spiritagent/icons/x";
import { Plus } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState, type ComponentProps } from "react";
import { useTranslation } from "react-i18next";

import { EFFORT_TOKENS, modelEffortOptionLabel } from "@spiritagent/ui/model-picker";
import { desktopModelPickerLabels } from "@/lib/ui-labels";
import { resolveConnectFormText, type ConnectFormFieldDto } from "@/lib/provider-model-profiles";
import { ModelMultiSelect } from "../model-multi-select";
import { ConnectFormSelect } from "./connect-form-section";
import { resolveDirectModelCapability } from "@spiritagent/api/provider-readiness";
import {
  ModelInputSelect,
  ModelOutputSelect,
  useModelCapabilityOptions,
} from "@/components/settings/models/model-capabilities-combobox";
import {
  defaultCustomModelCapabilities,
  type ManualModelProvider,
} from "@/components/settings/models/model-defaults";
import { Button } from "@spiritagent/ui/button";
import { Checkbox } from "@spiritagent/ui/checkbox";
import { Tooltip, TooltipContent, TooltipTrigger } from "@spiritagent/ui/tooltip";
import { DesktopFormInput } from "@spiritagent/ui/desktop-form-field";
import { DialogFooter, DialogFooterActions } from "@spiritagent/ui/dialog";
import { ScrollArea } from "@spiritagent/ui/scroll-area";
import { resolveModelDisplayTitle } from "@spiritagent/api/display-title";
import type {
  ProviderConnectResponse,
  ProviderManualModelsAddRequest,
  ProviderManualModelsAddResponse,
  ProviderManualModelsReplaceRequest,
  ProviderManualModelsReplaceResponse,
} from "@spiritagent/api/types";

import { parseOptionalPositiveInt } from "./form-utils";
import type { ConnectDialogError } from "./types";

export type ManualModelConfiguration = {
  models: ProviderManualModelsReplaceRequest["models"];
  replace: (
    request: ProviderManualModelsReplaceRequest,
  ) => Promise<ProviderManualModelsReplaceResponse>;
};

type ManualModelSectionProps = {
  configuration?: ManualModelConfiguration;
  provider: ManualModelProvider;
  protocolField: ConnectFormFieldDto | undefined;
  defaultProtocol: string | undefined;
  connectedInstanceId: string | null;
  existingModels: ProviderConnectResponse["instance"]["manualModels"];
  suggestedModels: ProviderConnectResponse["suggestedModels"];
  isBusy: boolean;
  errorMessage: string;
  setErrorState: (error: ConnectDialogError | null) => void;
  setRawError: (message: string) => void;
  setSubmitting: (submitting: boolean) => void;
  onProviderManualModelsAdd: (
    request: ProviderManualModelsAddRequest,
  ) => Promise<ProviderManualModelsAddResponse>;
  onConnected?: (instanceId: string) => void;
  onClose: () => void;
};

type SuggestedModel = NonNullable<ProviderConnectResponse["suggestedModels"]>[number];
type ManualModel = ManualModelConfiguration["models"][number];
const selectableEfforts = EFFORT_TOKENS.filter((value) => value !== "default");

function modelNameFields(name: string) {
  return { name, displayName: resolveModelDisplayTitle({ modelId: name.trim() }) };
}

function createRow(
  id: number,
  provider: ManualModelProvider,
  protocol: string | undefined,
  seed?: { suggestion: SuggestedModel } | { model: ManualModel },
) {
  const model = seed && "model" in seed ? seed.model : undefined;
  const source = seed && "suggestion" in seed ? seed.suggestion : model;
  const profile = model?.profile;
  const fields = modelNameFields(source?.name ?? "");
  const displayName = model ? (profile?.displayName ?? "") : fields.displayName;
  const initial = {
    name: fields.name,
    displayName,
    hasCustomDisplayName: !!displayName && displayName !== fields.displayName,
    capabilities: profile?.capabilities ?? defaultCustomModelCapabilities(provider),
    protocol: model?.protocol ?? protocol,
    efforts: profile?.effort?.values.filter((value) => value !== "default") ?? [],
    thinking: !!profile?.thinking,
    contextLength: profile?.contextLength?.toString() ?? "",
  };
  return { id, source, original: model, initial, ...initial };
}

function serializeRow(
  row: ReturnType<typeof createRow>,
  isLanguage: boolean,
  thinkingControl?: "switch" | "effort",
): ManualModel {
  const { original, initial } = row;
  const name = row.name.trim();
  const profile = { ...original?.profile };
  // Only replace edited fields. Unexposed profile parameters and inherited defaults must survive a round trip.
  if (!original || row.displayName !== initial.displayName) {
    const title = row.displayName.trim();
    if (title) profile.displayName = title;
    else delete profile.displayName;
  }
  const capabilitiesChanged = !original || row.capabilities !== initial.capabilities;
  const switchedToLanguage = isLanguage && !initial.capabilities.includes("languageModel");
  let protocol = original?.protocol;
  if (capabilitiesChanged) {
    profile.capabilities = row.capabilities;
    if (!isLanguage) {
      protocol = undefined;
      delete profile.contextLength;
      delete profile.effort;
      delete profile.thinking;
    }
  }
  const writeProtocol =
    isLanguage && (!original || switchedToLanguage || row.protocol !== initial.protocol);
  if (writeProtocol) {
    protocol = row.protocol;
  }
  if (isLanguage && (!original || initial.contextLength !== row.contextLength)) {
    const length = parseOptionalPositiveInt(row.contextLength);
    if (length !== undefined) profile.contextLength = length;
    else delete profile.contextLength;
  }
  if (isLanguage && (!original || switchedToLanguage || initial.efforts !== row.efforts)) {
    const previousDefault = profile.effort?.default;
    profile.effort = { values: row.efforts };
    if (
      previousDefault &&
      (previousDefault === "default" || row.efforts.includes(previousDefault))
    ) {
      profile.effort.default = previousDefault;
    }
  }
  if (writeProtocol || row.thinking !== initial.thinking) {
    if (thinkingControl === "effort" || (thinkingControl === "switch" && !row.thinking)) {
      delete profile.thinking;
    } else if (thinkingControl === "switch" && row.thinking && !profile.thinking) {
      profile.thinking = { switchable: true, defaultState: "on" };
    }
  }
  return {
    name,
    ...(protocol ? { protocol } : {}),
    ...(row.source?.name === name && row.source.metadata ? { metadata: row.source.metadata } : {}),
    ...(Object.keys(profile).length ? { profile } : {}),
  };
}

function ThinkingCheckbox({
  label,
  hint,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  const checkbox = (
    <Checkbox
      aria-label={label}
      checked={checked}
      disabled={disabled}
      className={disabled ? "pointer-events-none" : undefined}
      onCheckedChange={(value) => onChange(value === true)}
    />
  );
  if (!hint) return checkbox;
  return (
    <Tooltip delayDuration={300} disableHoverableContent>
      <TooltipTrigger asChild>
        <span className="flex h-full w-10 items-center justify-center">{checkbox}</span>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {hint}
      </TooltipContent>
    </Tooltip>
  );
}

function ModelField({
  id,
  error,
  ...props
}: ComponentProps<typeof DesktopFormInput> & { id: string; error?: string }) {
  return (
    <>
      <DesktopFormInput
        {...props}
        id={id}
        autoComplete="off"
        className="not-focus:text-ellipsis"
        aria-invalid={!!error}
        aria-describedby={error ? `${id}-error` : undefined}
      />
      {error ? (
        <p id={`${id}-error`} role="alert" className="mt-1 text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </>
  );
}

export function ManualModelSection({
  configuration,
  provider,
  connectedInstanceId,
  existingModels,
  suggestedModels,
  protocolField,
  defaultProtocol,
  isBusy,
  errorMessage,
  setErrorState,
  setRawError,
  setSubmitting,
  onProviderManualModelsAdd,
  onConnected,
  onClose,
}: ManualModelSectionProps) {
  const { t } = useTranslation();
  const prefix = useId();
  const supportsChat = provider.capabilities.includes("chat");
  const options = useModelCapabilityOptions(provider);
  const protocols = protocolField?.options;
  const protocolFor = (value: string | undefined) =>
    protocols?.find((option) => option.value === value);
  const labels = desktopModelPickerLabels(t);
  const effortOptions = selectableEfforts.map((value) => ({
    value,
    label: modelEffortOptionLabel(value, labels.effortValue),
  }));
  const viewportRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLTableSectionElement>(null);
  const names = new Set(configuration ? [] : existingModels?.map((model) => model.name));
  const [rows, setRows] = useState(() => {
    if (configuration?.models.length) {
      return configuration.models.map((model, index) =>
        createRow(index, provider, defaultProtocol, { model }),
      );
    }
    const suggestions = suggestedModels?.filter((model) => !names.has(model.name.trim()));
    return suggestions?.length
      ? suggestions.map((suggestion, index) =>
          createRow(index, provider, defaultProtocol, { suggestion }),
        )
      : [createRow(0, provider, defaultProtocol)];
  });
  const nextId = useRef(rows.length);
  const [showErrors, setShowErrors] = useState(false);

  // The full-width fade follows the sticky header, including wrapped labels in other locales.
  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    const header = headerRef.current;
    if (!viewport || !header) return;
    const observer = new ResizeObserver(() => {
      viewport.style.setProperty("--mask-header-height", `${header.offsetHeight}px`);
    });
    observer.observe(header);
    return () => observer.disconnect();
  }, []);

  const entries = rows.map((row) => {
    const isLanguage = supportsChat && row.capabilities.includes("languageModel");
    const operation = resolveDirectModelCapability(row, provider.modelCapabilities);
    // Keep an unavailable operation visible by ID without substituting another output.
    const output = isLanguage
      ? "languageModel"
      : (operation?.id ??
        row.capabilities.find((id) => !options.inputs.some((input) => input.value === id)) ??
        "");
    const protocol = isLanguage ? protocolFor(row.protocol) : undefined;
    const name = row.name.trim();
    const nameError = !name
      ? t("settings.modelNameRequired")
      : names.has(name)
        ? t("settings.modelNameDuplicate")
        : "";
    names.add(name);
    const contextLength = parseOptionalPositiveInt(row.contextLength);
    return {
      row,
      protocol,
      isLanguage,
      output,
      nameError,
      lengthError:
        isLanguage && Number.isNaN(contextLength) ? t("settings.contextLengthInvalid") : "",
    };
  });

  const showThinking = entries.some(
    ({ protocol }) => protocol?.modelControls?.thinking === "switch",
  );

  // Keep the protocol menu in place if the new column expands an end-aligned table.
  const atInlineEnd = useRef(false);
  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (showThinking && viewport && atInlineEnd.current) {
      viewport.scrollLeft = Math.sign(viewport.scrollLeft) * viewport.scrollWidth;
    }
  }, [showThinking]);

  const saveModels = async () => {
    if (isBusy || !connectedInstanceId) return;
    setErrorState(null);
    const invalid = entries.find((entry) => entry.nameError || entry.lengthError);
    if (invalid) {
      setShowErrors(true);
      const field = invalid.nameError ? "name" : "length";
      document.getElementById(`${prefix}-${invalid.row.id}-${field}`)?.focus();
      return;
    }

    setSubmitting(true);
    try {
      const models = entries.map(({ row, protocol, isLanguage }) =>
        serializeRow(row, isLanguage, protocol?.modelControls?.thinking),
      );
      if (configuration) {
        await configuration.replace({
          instanceId: connectedInstanceId,
          models,
          expectedModels: configuration.models,
        });
      } else {
        await onProviderManualModelsAdd({
          instanceId: connectedInstanceId,
          models,
          setActiveModel: true,
        });
      }
      onConnected?.(connectedInstanceId);
      onClose();
    } catch (error) {
      setRawError(error instanceof Error ? error.message : String(error));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form
      className="grid min-w-0 gap-4 rounded-b-[inherit]"
      onSubmit={(event) => {
        event.preventDefault();
        void saveModels();
      }}
    >
      <ScrollArea
        viewportRef={viewportRef}
        onScrollCapture={(event) => {
          const viewport = viewportRef.current;
          if (!viewport || event.target !== viewport) return;
          const remaining =
            viewport.scrollWidth - viewport.clientWidth - Math.abs(viewport.scrollLeft);
          atInlineEnd.current = remaining <= 1;
        }}
        type="always"
        scrollbars="both"
        overscroll="contain"
        className="inline-scroll-fade -mx-4 -my-0.5 [--pinned-end-width:2.5rem] [&>[data-orientation=horizontal]]:hidden"
        viewportClassName="max-h-[min(55dvh,28rem)] scroll-pt-10 scroll-pe-(--pinned-end-width) scroll-ps-4 pb-0.5 [&>div]:!w-full [&>div]:ps-4"
      >
        <table
          className="w-full table-fixed text-start wrap-anywhere"
          style={{
            minWidth: `${51 + (supportsChat ? 11 : 0) + (showThinking ? 4 : 0) + (protocolField ? 12 : 0)}rem`,
          }}
        >
          <thead
            ref={headerRef}
            className="sticky top-0 z-10 bg-popover text-xs text-muted-foreground"
          >
            <tr className="[&>th]:pt-0.5 [&>th]:pb-1.5 [&>th]:text-start [&>th]:font-normal">
              <th scope="col" className="w-44">
                {t("settings.name")}
              </th>
              <th scope="col" className="w-40">
                {t("settings.displayName")}
              </th>
              <th scope="col" className="w-32">
                {t("settings.modelOutput")}
              </th>
              <th scope="col">{t("settings.modelInput")}</th>
              {supportsChat ? (
                <th scope="col" className="w-44">
                  {labels.effort}
                </th>
              ) : null}
              {showThinking ? (
                <th scope="col" className="w-16 pe-3">
                  <div className="text-center">{labels.thinking}</div>
                </th>
              ) : null}
              <th scope="col" className="w-28">
                {t("settings.contextLength")}
              </th>
              {protocolField ? (
                <th scope="col" className="w-48">
                  {resolveConnectFormText(protocolField.label)}
                </th>
              ) : null}
              <th scope="col" className="w-(--pinned-end-width)">
                <span className="sr-only">{t("common.remove")}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {entries.map(({ row, protocol, isLanguage, output, nameError, lengthError }, index) => {
              const controls = protocol?.modelControls;
              const allowed = isLanguage ? controls?.efforts : [];
              const id = `${prefix}-${row.id}`;
              const update = (patch: Partial<Omit<typeof row, "id">>) => {
                setRows((current) =>
                  current.map((item) => (item.id === row.id ? { ...item, ...patch } : item)),
                );
              };
              return (
                <tr key={row.id} className="align-top [&:not(:last-child)>td]:pb-2.5">
                  <td className="pe-3">
                    <ModelField
                      id={`${id}-name`}
                      aria-label={t("settings.name")}
                      error={showErrors ? nameError : undefined}
                      value={row.name}
                      disabled={isBusy}
                      placeholder={t("settings.modelNameExample")}
                      autoFocus={!row.source}
                      onChange={(event) => {
                        const name = event.target.value;
                        update(row.hasCustomDisplayName ? { name } : modelNameFields(name));
                      }}
                    />
                  </td>
                  <td className="pe-3">
                    <ModelField
                      id={`${id}-display-name`}
                      aria-label={t("settings.displayName")}
                      value={row.displayName}
                      disabled={isBusy}
                      placeholder={t("settings.optional")}
                      onChange={(event) => {
                        const displayName = event.target.value;
                        update({ displayName, hasCustomDisplayName: !!displayName.trim() });
                      }}
                    />
                  </td>
                  <td className="pe-3">
                    <ModelOutputSelect
                      id={`${id}-output`}
                      options={options}
                      output={output}
                      disabled={isBusy}
                      onChange={(next) => {
                        if (next !== output) update({ capabilities: [next] });
                      }}
                    />
                  </td>
                  <td className="pe-3">
                    <ModelInputSelect
                      id={`${id}-input`}
                      options={options}
                      output={output}
                      value={row.capabilities}
                      disabled={isBusy}
                      onChange={(capabilities) => update({ capabilities })}
                    />
                  </td>
                  {supportsChat ? (
                    <td className="pe-3">
                      <ModelMultiSelect
                        id={`${id}-effort`}
                        label={labels.effort}
                        options={
                          allowed
                            ? effortOptions.filter(({ value }) => allowed.includes(value))
                            : effortOptions
                        }
                        value={isLanguage ? row.efforts : []}
                        disabled={isBusy || !isLanguage}
                        onChange={(next) =>
                          update({
                            efforts: selectableEfforts.filter((value) => next.includes(value)),
                          })
                        }
                      />
                    </td>
                  ) : null}
                  {showThinking ? (
                    <td className="pe-3">
                      <div className="flex h-[2.125rem] items-center justify-center">
                        <ThinkingCheckbox
                          label={labels.thinking}
                          hint={
                            controls?.thinking === "effort"
                              ? t("settings.protocolThinkingByEffort", {
                                  protocol: resolveConnectFormText(protocol?.label) || row.protocol,
                                  effort: labels.effort,
                                })
                              : undefined
                          }
                          disabled={isBusy || controls?.thinking !== "switch"}
                          checked={isLanguage && row.thinking}
                          onChange={(thinking) => update({ thinking })}
                        />
                      </div>
                    </td>
                  ) : null}
                  <td className={protocolField ? "pe-3" : "pe-1"}>
                    <ModelField
                      id={`${id}-length`}
                      aria-label={t("settings.contextLength")}
                      error={showErrors ? lengthError : undefined}
                      inputMode="numeric"
                      value={isLanguage ? row.contextLength : ""}
                      disabled={isBusy || !isLanguage}
                      placeholder={isLanguage ? t("settings.optional") : ""}
                      onChange={(event) => update({ contextLength: event.target.value })}
                    />
                  </td>
                  {protocolField ? (
                    <td className="pe-1">
                      <ConnectFormSelect
                        id={`${id}-protocol`}
                        field={protocolField}
                        value={isLanguage ? (row.protocol ?? "") : ""}
                        disabled={isBusy || !isLanguage}
                        onValueChange={(protocol) => {
                          const next = protocolFor(protocol)?.modelControls;
                          const levels = next?.efforts;
                          update({
                            protocol,
                            efforts: levels
                              ? row.efforts.filter((level) => levels.includes(level))
                              : row.efforts,
                            thinking: next?.thinking === "switch" && row.thinking,
                          });
                        }}
                      />
                    </td>
                  ) : null}
                  <td className="sticky end-0 z-1 bg-popover pe-2">
                    <Button
                      id={`${id}-remove`}
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="mt-px text-muted-foreground"
                      aria-label={t("settings.removeManualModel")}
                      disabled={isBusy || (rows.length === 1 && !configuration?.models.length)}
                      onClick={() => {
                        const adjacent = rows[index + 1] ?? rows[index - 1];
                        const target =
                          rows.length > 2 || configuration?.models.length ? "remove" : "name";
                        document
                          .getElementById(
                            adjacent ? `${prefix}-${adjacent.id}-${target}` : `${prefix}-add`,
                          )
                          ?.focus();
                        setRows((current) => current.filter((item) => item.id !== row.id));
                      }}
                    >
                      <X className="size-4" aria-hidden strokeWidth={1.75} />
                    </Button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </ScrollArea>
      {errorMessage ? (
        <p
          role="alert"
          className="max-h-20 overflow-auto text-xs leading-5 wrap-anywhere text-destructive"
        >
          {errorMessage}
        </p>
      ) : null}
      <DialogFooter layout="split" className="flex-row flex-wrap items-center justify-between">
        <Button
          id={`${prefix}-add`}
          type="button"
          variant="outline"
          size="sm"
          disabled={isBusy}
          onClick={() => {
            const row = createRow(nextId.current++, provider, defaultProtocol);
            setRows((current) => [...current, row]);
          }}
        >
          <Plus className="size-3.5" aria-hidden strokeWidth={1.75} />
          {t("common.add")}
        </Button>
        <DialogFooterActions className="ms-auto flex-row">
          <Button type="button" variant="outline" size="sm" disabled={isBusy} onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            type="submit"
            size="sm"
            disabled={isBusy || entries.some(({ output }) => !output)}
          >
            {isBusy ? <LoaderCircle className="size-4 animate-spin" strokeWidth={1.75} /> : null}
            {t("common.save")}
          </Button>
        </DialogFooterActions>
      </DialogFooter>
    </form>
  );
}
