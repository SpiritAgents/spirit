/** @vitest-environment jsdom */

import "./setup";

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { FontSelect } from "@/components/font-select";
import i18n from "@/lib/i18n";

afterEach(() => vi.unstubAllGlobals());

test("browser font choices collapse duplicate faces and retain the saved family", async () => {
  vi.stubGlobal("queryLocalFonts", async () => [
    { family: " Zeta " },
    { family: "alpha" },
    { family: "Alpha" },
    { family: "Zeta" },
    { family: "system" },
    { family: "  " },
    {},
  ]);
  render(<FontSelect value="Mono" onValueChange={vi.fn()} />);
  const trigger = screen.getByRole("combobox");
  await waitFor(() => expect(trigger.hasAttribute("disabled")).toBe(false));
  fireEvent.click(trigger);
  const options = await screen.findAllByRole("option");
  expect(options.map((option) => option.textContent)).toEqual([
    i18n.t("settings.fontSystem"),
    ...["Zeta", "alpha", "Alpha", "Mono"].sort((a, b) =>
      a.localeCompare(b, undefined, { sensitivity: "base" }),
    ),
  ]);
});
