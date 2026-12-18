import { useMemo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { resolveModelDisplayTitle } from "@spiritagent/api/display-title";
import { DialogLabelsProvider } from "@spiritagent/ui/dialog";
import { DirectionProvider } from "@spiritagent/ui/direction";
import {
  buildModelPickerLabels,
  ModelPickerLabelsProvider,
  ModelPickerRuntimeProvider,
} from "@spiritagent/ui/model-picker";
import { TooltipProvider } from "@spiritagent/ui/tooltip";

const modelPickerRuntime = { resolveModelDisplayTitle };

export function AutomationProviders({
  children,
  dir,
}: {
  children: ReactNode;
  dir: "ltr" | "rtl";
}) {
  const { t } = useTranslation();
  const pickerLabels = useMemo(() => buildModelPickerLabels(t), [t]);
  const dialogLabels = useMemo(() => ({ close: t("common.close") }), [t]);

  return (
    <DirectionProvider dir={dir}>
      <ModelPickerRuntimeProvider value={modelPickerRuntime}>
        <ModelPickerLabelsProvider value={pickerLabels}>
          <DialogLabelsProvider value={dialogLabels}>
            <TooltipProvider delayDuration={300}>{children}</TooltipProvider>
          </DialogLabelsProvider>
        </ModelPickerLabelsProvider>
      </ModelPickerRuntimeProvider>
    </DirectionProvider>
  );
}
