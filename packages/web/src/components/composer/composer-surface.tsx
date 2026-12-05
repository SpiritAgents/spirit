import { useMemo, useRef, useLayoutEffect } from "react";
import {
  ComposerSurface as UiComposerSurface,
  type ComposerSurfaceProps as UiComposerSurfaceProps,
} from "@spiritagent/ui/composer";
import type { ModelPickerShortcutTarget } from "@spiritagent/ui/model-picker";
import { ComposerEditCommandPlugin } from "@/lib/composer-lexical/plugins/composer-edit-command-plugin";
import {
  notifyModelPickerFocused,
  registerModelPicker,
  unregisterModelPicker,
} from "@/lib/model-picker-shortcut-bridge";

const defaultModelPickerShortcutTarget: ModelPickerShortcutTarget = {
  register: registerModelPicker,
  unregister: unregisterModelPicker,
  notifyFocused: notifyModelPickerFocused,
};

/**
 * Desktop adapter of the shared composer surface: neutral model-picker props and the
 * Cmd+/ picker shortcut bridge. Labels/localization and model semantics come from
 * the app-root providers (App.tsx).
 */
export type ComposerSurfaceProps = Omit<
  UiComposerSurfaceProps,
  "modelPickerShortcutTarget" | "extraPlugins"
> & {
  /** Skip Cmd+/ registration when this composer surface is hidden behind another active surface. */
  disableModelPickerShortcut?: boolean;
  /** Optional hook invoked right before Cmd+/ opens the model picker (e.g. expand a collapsed floating composer). */
  onBeforeModelPickerShortcutOpen?: () => void;
};

export function ComposerSurface({
  disableModelPickerShortcut = false,
  onBeforeModelPickerShortcutOpen,
  ...props
}: ComposerSurfaceProps) {
  const beforeOpenRef = useRef(onBeforeModelPickerShortcutOpen);
  useLayoutEffect(() => {
    beforeOpenRef.current = onBeforeModelPickerShortcutOpen;
  }, [onBeforeModelPickerShortcutOpen]);

  const shortcutTarget = useMemo<ModelPickerShortcutTarget | undefined>(() => {
    if (disableModelPickerShortcut) {
      return undefined;
    }
    if (!onBeforeModelPickerShortcutOpen) {
      return defaultModelPickerShortcutTarget;
    }
    return {
      register(registration) {
        return registerModelPicker({
          ...registration,
          open() {
            beforeOpenRef.current?.();
            registration.open();
          },
        });
      },
      unregister: unregisterModelPicker,
      notifyFocused: notifyModelPickerFocused,
    };
  }, [disableModelPickerShortcut, onBeforeModelPickerShortcutOpen]);

  return (
    <UiComposerSurface
      {...props}
      modelPickerShortcutTarget={shortcutTarget}
      extraPlugins={<ComposerEditCommandPlugin />}
    />
  );
}
