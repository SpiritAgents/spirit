/** @vitest-environment jsdom */

import "./setup";

import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { ModelCapabilitiesCombobox } from "@/components/settings/models/model-capabilities-combobox";
import {
  defaultCustomModelCapabilities,
  type ManualModelProvider,
} from "@/components/settings/models/model-defaults";

const provider: ManualModelProvider = { capabilities: ["chat"] };

test("removing the final capability restores defaults and returns focus without opening the list", () => {
  const onChange = vi.fn();
  render(
    <ModelCapabilitiesCombobox
      provider={provider}
      id="capabilities"
      value={["image"]}
      onChange={onChange}
    />,
  );
  const trigger = screen.getByRole("combobox");
  const remove = screen.getByRole("button", { name: "Remove Image" });
  remove.focus();
  fireEvent.click(remove);
  expect(onChange).toHaveBeenCalledExactlyOnceWith(defaultCustomModelCapabilities(provider));
  expect(document.activeElement).toBe(trigger);
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
});

test("multi-select remains open after a choice and disables chip actions with the field", async () => {
  const onChange = vi.fn();
  const { rerender } = render(
    <ModelCapabilitiesCombobox
      provider={provider}
      id="capabilities"
      value={["image"]}
      onChange={onChange}
    />,
  );
  const trigger = screen.getByRole("combobox");
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name: /^Audio/ }));
  expect(onChange).toHaveBeenCalledExactlyOnceWith(["image", "audio"]);
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  rerender(
    <ModelCapabilitiesCombobox
      provider={provider}
      id="capabilities"
      value={["image", "audio"]}
      disabled
      onChange={onChange}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Remove Audio" }));
  expect(onChange).toHaveBeenCalledOnce();
});
