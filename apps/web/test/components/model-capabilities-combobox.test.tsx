/** @vitest-environment jsdom */

import "./setup";

import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import {
  ModelInputSelect,
  useModelCapabilityOptions,
} from "@/components/settings/models/model-capabilities-combobox";

function Inputs({
  value,
  onChange,
  disabled,
}: {
  value: string[];
  onChange: (value: string[]) => void;
  disabled?: boolean;
}) {
  const options = useModelCapabilityOptions({ capabilities: ["chat"] });
  return (
    <ModelInputSelect
      id="inputs"
      options={options}
      output="languageModel"
      value={value}
      onChange={onChange}
      disabled={disabled}
    />
  );
}

test("removing the last optional input keeps language and returns focus without opening the list", () => {
  const onChange = vi.fn();
  render(<Inputs value={["languageModel", "image"]} onChange={onChange} />);
  const trigger = screen.getByRole("combobox");
  const remove = screen.getByRole("button", { name: "Remove Image" });
  remove.focus();
  fireEvent.click(remove);
  expect(onChange).toHaveBeenCalledExactlyOnceWith(["languageModel"]);
  expect(document.activeElement).toBe(trigger);
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
});

test("multi-select remains open after a choice and disables chip actions with the field", async () => {
  const onChange = vi.fn();
  const { rerender } = render(<Inputs value={["languageModel", "image"]} onChange={onChange} />);
  const trigger = screen.getByRole("combobox");
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name: /^Audio/ }));
  expect(onChange).toHaveBeenCalledExactlyOnceWith(["languageModel", "image", "audio"]);
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  rerender(<Inputs value={["languageModel", "image", "audio"]} disabled onChange={onChange} />);
  fireEvent.click(screen.getByRole("button", { name: "Remove Audio" }));
  expect(onChange).toHaveBeenCalledOnce();
});
