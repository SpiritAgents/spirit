import assert from "node:assert/strict";
import { test } from "vitest";

import {
  buildLinuxFileShortcutItems,
  buildViewZoomMenuItems,
} from "../../electron/application-menu-shortcuts.ts";

const zoomLabels = {
  zoomIn: "Zoom In",
  zoomOut: "Zoom Out",
  zoomReset: "Reset Zoom",
};

test("macOS View zoom items support both unshifted Command+= and shifted Command+Plus", () => {
  const actions = [];
  const items = buildViewZoomMenuItems({
    platform: "darwin",
    labels: zoomLabels,
    onZoom: (action) => actions.push(action),
  });

  const visibleZoomIn = items.find((item) => item.label === "Zoom In" && item.visible !== false);
  const hiddenZoomIn = items.find((item) => item.label === "Zoom In" && item.visible === false);
  const zoomOut = items.find((item) => item.label === "Zoom Out");
  const zoomReset = items.find((item) => item.label === "Reset Zoom");

  assert.equal(visibleZoomIn?.accelerator, "Command+=");
  assert.equal(hiddenZoomIn?.accelerator, "Command+Plus");
  assert.equal(hiddenZoomIn?.acceleratorWorksWhenHidden, true);
  assert.equal(zoomOut?.accelerator, "Command+-");
  assert.equal(zoomReset?.accelerator, "Command+0");

  visibleZoomIn?.click?.();
  hiddenZoomIn?.click?.();
  zoomOut?.click?.();
  zoomReset?.click?.();
  assert.deepEqual(actions, ["in", "in", "out", "reset"]);
});

test("Linux View zoom items display shortcuts without registering duplicate GTK accelerators", () => {
  const actions = [];
  const items = buildViewZoomMenuItems({
    platform: "linux",
    labels: zoomLabels,
    onZoom: (action) => actions.push(action),
  });

  assert.equal(items.length, 3);
  assert.deepEqual(
    items.map((item) => ({
      label: item.label,
      accelerator: item.accelerator,
      registerAccelerator: item.registerAccelerator,
    })),
    [
      { label: "Zoom In", accelerator: "Control+=", registerAccelerator: false },
      { label: "Zoom Out", accelerator: "Control+-", registerAccelerator: false },
      { label: "Reset Zoom", accelerator: "Control+0", registerAccelerator: false },
    ],
  );

  for (const item of items) {
    item.click?.();
  }
  assert.deepEqual(actions, ["in", "out", "reset"]);
});

test("Linux File menu keeps New Thread and Settings shortcuts renderer-owned", () => {
  let newSessions = 0;
  let settingsOpens = 0;
  const items = buildLinuxFileShortcutItems({
    labels: {
      newThread: "New Thread",
      settings: "Settings",
      quit: "Quit",
    },
    onNewSession: () => {
      newSessions += 1;
    },
    onOpenSettings: () => {
      settingsOpens += 1;
    },
  });

  const newThread = items.find((item) => item.label === "New Thread");
  const settings = items.find((item) => item.label === "Settings");
  const quit = items.find((item) => item.role === "quit");

  assert.equal(newThread?.accelerator, "Control+N");
  assert.equal(newThread?.registerAccelerator, false);
  assert.equal(settings?.accelerator, "Control+,");
  assert.equal(settings?.registerAccelerator, false);
  assert.equal(quit?.label, "Quit");

  newThread?.click?.();
  settings?.click?.();
  assert.equal(newSessions, 1);
  assert.equal(settingsOpens, 1);
});
