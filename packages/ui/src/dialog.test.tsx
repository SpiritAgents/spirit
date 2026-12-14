/** @vitest-environment jsdom */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogLabelsProvider,
  DialogTitle,
} from "./dialog.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement | null = null;
let root: Root | null = null;

afterEach(() => {
  if (root) {
    act(() => {
      root?.unmount();
    });
    root = null;
  }
  container?.remove();
  container = null;
});

function renderDialog(element: React.ReactElement) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root?.render(element);
  });
}

describe("Dialog close label localization", () => {
  it("falls back to Close when neither closeLabel nor DialogLabelsProvider is supplied", () => {
    renderDialog(
      <Dialog open>
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>Details</DialogTitle>
          <DialogFooter showCloseButton />
        </DialogContent>
      </Dialog>,
    );

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    const srClose = dialog?.querySelector<HTMLElement>("button .sr-only");
    const footerClose = dialog?.querySelector<HTMLButtonElement>(
      '[data-slot="dialog-footer"] button',
    );
    expect(srClose?.textContent).toBe("Close");
    expect(footerClose?.textContent).toBe("Close");
  });

  it("uses localized labels from DialogLabelsProvider for both DialogContent and DialogFooter", () => {
    renderDialog(
      <DialogLabelsProvider value={{ close: "关闭" }}>
        <Dialog open>
          <DialogContent aria-describedby={undefined}>
            <DialogTitle>详情</DialogTitle>
            <DialogFooter showCloseButton />
          </DialogContent>
        </Dialog>
      </DialogLabelsProvider>,
    );

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    const cornerCloseButton = dialog?.querySelector<HTMLButtonElement>('button[title="关闭"]');
    const srClose = cornerCloseButton?.querySelector<HTMLElement>(".sr-only");
    const footerClose = dialog?.querySelector<HTMLButtonElement>(
      '[data-slot="dialog-footer"] button',
    );
    expect(cornerCloseButton).not.toBeNull();
    expect(srClose?.textContent).toBe("关闭");
    expect(footerClose?.textContent).toBe("关闭");
  });

  it("lets explicit closeLabel props override DialogLabelsProvider", () => {
    renderDialog(
      <DialogLabelsProvider value={{ close: "关闭" }}>
        <Dialog open>
          <DialogContent aria-describedby={undefined} closeLabel="Dismiss">
            <DialogTitle>Details</DialogTitle>
            <DialogFooter showCloseButton closeLabel="Done" />
          </DialogContent>
        </Dialog>
      </DialogLabelsProvider>,
    );

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    const cornerCloseButton = dialog?.querySelector<HTMLButtonElement>('button[title="Dismiss"]');
    const srClose = cornerCloseButton?.querySelector<HTMLElement>(".sr-only");
    const footerClose = dialog?.querySelector<HTMLButtonElement>(
      '[data-slot="dialog-footer"] button',
    );
    expect(cornerCloseButton).not.toBeNull();
    expect(srClose?.textContent).toBe("Dismiss");
    expect(footerClose?.textContent).toBe("Done");
  });
});
