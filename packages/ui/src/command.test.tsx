/** @vitest-environment jsdom */

import { act } from "react";
import { expect, it } from "vitest";

import { Command, CommandDialog, CommandInput } from "./command.js";
import { render } from "./test/render.js";

it("links the command dialog to its title and description until it closes", async () => {
  const show = (open: boolean) =>
    render(
      <CommandDialog open={open} title="Actions" description="Search actions">
        <Command>
          <CommandInput placeholder="Search" />
        </Command>
      </CommandDialog>,
    );

  show(true);
  const dialog = document.querySelector('[role="dialog"]')!;
  const title = document.getElementById(dialog.getAttribute("aria-labelledby")!)!;
  const description = document.getElementById(dialog.getAttribute("aria-describedby")!)!;
  expect(dialog.contains(title)).toBe(true);
  expect(title.textContent).toBe("Actions");
  expect(dialog.contains(description)).toBe(true);
  expect(description.textContent).toBe("Search actions");

  await act(async () => {
    show(false);
  });
  expect(title.isConnected).toBe(false);
  expect(description.isConnected).toBe(false);
});
