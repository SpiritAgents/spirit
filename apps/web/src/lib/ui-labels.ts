import type { TFunction } from "i18next";

import { buildComposerLabels } from "@spiritagent/ui/composer";
import { buildModelPickerLabels } from "@spiritagent/ui/model-picker";

export function desktopComposerLabels(t: TFunction) {
  return buildComposerLabels(t);
}

export function desktopModelPickerLabels(t: TFunction) {
  return buildModelPickerLabels(t);
}
