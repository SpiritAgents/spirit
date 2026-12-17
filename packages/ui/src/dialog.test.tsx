/** @vitest-environment jsdom */

import { expect, it } from "vitest";

import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogLabelsProvider,
  DialogTitle,
} from "./dialog.js";
import { accessibleText, render } from "./test/render.js";

it("uses localized dialog close labels unless the caller supplies overrides", () => {
  const show = (corner?: string, footer?: string) => {
    render(
      <DialogLabelsProvider value={{ close: "关闭" }}>
        <Dialog open>
          <DialogContent aria-describedby={undefined} closeLabel={corner}>
            <DialogTitle>Details</DialogTitle>
            <DialogFooter showCloseButton closeLabel={footer} />
          </DialogContent>
        </Dialog>
      </DialogLabelsProvider>,
    );
    const dialog = document.querySelector('[role="dialog"]')!;
    const close = dialog.querySelector<HTMLButtonElement>("button[title]")!;
    expect(close.title).toBe(corner ?? "关闭");
    expect(accessibleText(close)).toBe(corner ?? "关闭");
    expect(accessibleText(dialog.querySelector('[data-slot="dialog-footer"] button')!)).toBe(
      footer ?? "关闭",
    );
  };

  show();
  show("Dismiss", "Done");
});
