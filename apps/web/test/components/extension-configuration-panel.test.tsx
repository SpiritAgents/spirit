/** @vitest-environment jsdom */

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

import "./setup";

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { ExtensionConfigurationPanel } from "@/components/settings/panels/extension-configuration-panel";
import i18n from "@/lib/i18n";
import type { DesktopExtensionListItem } from "@spiritagent/api/types";

function makeExtensionItem(
  overrides: Partial<DesktopExtensionListItem> = {},
): DesktopExtensionListItem {
  return {
    id: "ext-demo",
    displayName: "Demo Extension",
    version: "1.0.0",
    enabled: true,
    supportedHosts: ["desktop"],
    settingsSchema: [
      {
        key: "maxRetries",
        title: "Max Retries",
        type: "number",
        defaultValue: 3,
      },
      {
        key: "endpoint",
        title: "Endpoint",
        type: "string",
        defaultValue: "http://127.0.0.1:4000",
      },
      {
        key: "autoSync",
        title: "Auto Sync",
        type: "boolean",
        defaultValue: false,
      },
    ],
    settingsValues: {
      maxRetries: 3,
      endpoint: "http://127.0.0.1:4000",
      autoSync: false,
    },
    ...overrides,
  };
}

beforeEach(async () => {
  await i18n.changeLanguage("en-US");
});

afterEach(() => {
  cleanup();
});

test("rejects non-finite number input with inline alert and clears error on edit", async () => {
  const onUpdateExtensionSettings = vi.fn(async () => {});
  render(
    <ExtensionConfigurationPanel
      item={makeExtensionItem()}
      extensionsBusy={false}
      onUpdateExtensionSettings={onUpdateExtensionSettings}
    />,
  );

  const retriesInput = screen.getByLabelText("Max Retries") as HTMLInputElement;
  const saveButtons = screen.getAllByRole("button", { name: "Save" });
  const retriesSaveButton = saveButtons[0] as HTMLButtonElement;

  expect(retriesSaveButton.disabled).toBe(true);

  fireEvent.change(retriesInput, { target: { value: "abc" } });
  expect(retriesSaveButton.disabled).toBe(false);
  fireEvent.click(retriesSaveButton);

  expect(onUpdateExtensionSettings).not.toHaveBeenCalled();
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toBe("Enter a valid number.");
  expect(retriesInput.getAttribute("aria-invalid")).toBe("true");
  expect(retriesInput.getAttribute("aria-describedby")).toBe(alert.id);

  fireEvent.change(retriesInput, { target: { value: "1e999" } });
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.click(retriesSaveButton);
  expect(onUpdateExtensionSettings).not.toHaveBeenCalled();
  expect((await screen.findByRole("alert")).textContent).toBe("Enter a valid number.");
});

test("clears draft after save resolves so updated settingsValues are reflected", async () => {
  const onUpdateExtensionSettings = vi.fn(async () => {});
  const initialItem = makeExtensionItem();
  const { rerender } = render(
    <ExtensionConfigurationPanel
      item={initialItem}
      extensionsBusy={false}
      onUpdateExtensionSettings={onUpdateExtensionSettings}
    />,
  );

  const retriesInput = screen.getByLabelText("Max Retries") as HTMLInputElement;
  const retriesSaveButton = screen.getAllByRole("button", { name: "Save" })[0] as HTMLButtonElement;

  fireEvent.change(retriesInput, { target: { value: "5" } });
  fireEvent.click(retriesSaveButton);

  await waitFor(() => {
    expect(onUpdateExtensionSettings).toHaveBeenCalledWith({
      id: "ext-demo",
      values: { maxRetries: 5 },
    });
  });

  // Simulate host normalizing/updating settingsValues after save completes
  rerender(
    <ExtensionConfigurationPanel
      item={makeExtensionItem({
        settingsValues: {
          maxRetries: 10,
          endpoint: "http://127.0.0.1:4000",
          autoSync: false,
        },
      })}
      extensionsBusy={false}
      onUpdateExtensionSettings={onUpdateExtensionSettings}
    />,
  );

  expect((screen.getByLabelText("Max Retries") as HTMLInputElement).value).toBe("10");
  expect((screen.getAllByRole("button", { name: "Save" })[0] as HTMLButtonElement).disabled).toBe(
    true,
  );
});

test("preserves draft and shows alert when saving fails", async () => {
  const onUpdateExtensionSettings = vi.fn(async () => {
    throw new Error("Host rejected setting");
  });

  render(
    <ExtensionConfigurationPanel
      item={makeExtensionItem()}
      extensionsBusy={false}
      onUpdateExtensionSettings={onUpdateExtensionSettings}
    />,
  );

  const endpointInput = screen.getByLabelText("Endpoint") as HTMLInputElement;
  const endpointSaveButton = screen.getAllByRole("button", {
    name: "Save",
  })[1] as HTMLButtonElement;

  fireEvent.change(endpointInput, { target: { value: "http://127.0.0.1:5000" } });
  fireEvent.click(endpointSaveButton);

  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toBe("Host rejected setting");
  expect(endpointInput.value).toBe("http://127.0.0.1:5000");
  expect(endpointSaveButton.disabled).toBe(false);
});

test("supports Enter to save, Escape to revert, and ignores IME composing keys", async () => {
  const onUpdateExtensionSettings = vi.fn(async () => {});

  render(
    <ExtensionConfigurationPanel
      item={makeExtensionItem()}
      extensionsBusy={false}
      onUpdateExtensionSettings={onUpdateExtensionSettings}
    />,
  );

  const endpointInput = screen.getByLabelText("Endpoint") as HTMLInputElement;
  fireEvent.change(endpointInput, { target: { value: "http://127.0.0.1:9000" } });

  // IME composing Enter should not submit
  fireEvent.keyDown(endpointInput, { key: "Enter", isComposing: true });
  expect(onUpdateExtensionSettings).not.toHaveBeenCalled();

  // Escape reverts draft to persisted value
  fireEvent.keyDown(endpointInput, { key: "Escape" });
  expect(endpointInput.value).toBe("http://127.0.0.1:4000");

  // Enter submits dirty value
  fireEvent.change(endpointInput, { target: { value: "http://127.0.0.1:8080" } });
  fireEvent.keyDown(endpointInput, { key: "Enter" });

  await waitFor(() => {
    expect(onUpdateExtensionSettings).toHaveBeenCalledWith({
      id: "ext-demo",
      values: { endpoint: "http://127.0.0.1:8080" },
    });
  });
});
