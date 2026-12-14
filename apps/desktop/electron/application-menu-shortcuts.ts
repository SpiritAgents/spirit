export type UiLayoutZoomAction = "in" | "out" | "reset";

/**
 * Builds the View -> Zoom In / Zoom Out / Reset Zoom menu items:
 * - macOS (`darwin`): visible `Command+=` handles unshifted `Cmd+=` on US/JIS keyboards, while a
 *   hidden `Command+Plus` companion (`acceleratorWorksWhenHidden: true`) handles shifted `Cmd++`
 *   and layouts with a dedicated `+` key.
 * - Linux (and other non-macOS menu bar platforms): sets `registerAccelerator: false` so GTK
 *   displays the shortcuts and supports menu clicks while the renderer shortcut handler remains
 *   the single keyboard owner (preventing duplicate zoom steps and honoring image-preview guards).
 */
export function buildViewZoomMenuItems(options: {
  platform: NodeJS.Platform;
  labels: {
    zoomIn: string;
    zoomOut: string;
    zoomReset: string;
  };
  onZoom: (action: UiLayoutZoomAction) => void;
}): Electron.MenuItemConstructorOptions[] {
  const { platform, labels, onZoom } = options;
  if (platform === "darwin") {
    return [
      {
        label: labels.zoomIn,
        accelerator: "Command+=",
        click: () => {
          onZoom("in");
        },
      },
      {
        label: labels.zoomIn,
        accelerator: "Command+Plus",
        visible: false,
        acceleratorWorksWhenHidden: true,
        click: () => {
          onZoom("in");
        },
      },
      {
        label: labels.zoomOut,
        accelerator: "Command+-",
        click: () => {
          onZoom("out");
        },
      },
      {
        label: labels.zoomReset,
        accelerator: "Command+0",
        click: () => {
          onZoom("reset");
        },
      },
    ];
  }

  return [
    {
      label: labels.zoomIn,
      accelerator: "Control+=",
      registerAccelerator: false,
      click: () => {
        onZoom("in");
      },
    },
    {
      label: labels.zoomOut,
      accelerator: "Control+-",
      registerAccelerator: false,
      click: () => {
        onZoom("out");
      },
    },
    {
      label: labels.zoomReset,
      accelerator: "Control+0",
      registerAccelerator: false,
      click: () => {
        onZoom("reset");
      },
    },
  ];
}

/**
 * Builds Linux File menu items. `New Thread` and `Settings` set `registerAccelerator: false` so
 * GTK displays their hints and handles clicks while `useDesktopKeyboardShortcuts` remains the sole
 * keyboard handler (enforcing `isEditableShortcutTarget` and avoiding duplicate dispatch).
 */
export function buildLinuxFileShortcutItems(options: {
  labels: {
    newThread: string;
    settings: string;
    quit: string;
  };
  onNewSession: () => void;
  onOpenSettings: () => void;
}): Electron.MenuItemConstructorOptions[] {
  const { labels, onNewSession, onOpenSettings } = options;
  return [
    {
      label: labels.newThread,
      accelerator: "Control+N",
      registerAccelerator: false,
      click: onNewSession,
    },
    { type: "separator" },
    {
      label: labels.settings,
      accelerator: "Control+,",
      registerAccelerator: false,
      click: onOpenSettings,
    },
    { type: "separator" },
    { role: "quit", label: labels.quit },
  ];
}
