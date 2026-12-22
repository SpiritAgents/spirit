/** @vitest-environment jsdom */

import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { render } from "./test/render.js";
import { Checkbox } from "./checkbox.js";

describe("Checkbox", () => {
  it("advances an indeterminate checkbox to checked and unchecked on successive clicks", () => {
    const onCheckedChange = vi.fn();
    const container = render(
      <Checkbox
        defaultChecked="indeterminate"
        onCheckedChange={onCheckedChange}
        aria-label="Partial selection"
      />,
    );

    const checkbox = container.querySelector<HTMLButtonElement>('[role="checkbox"]')!;
    expect(checkbox.getAttribute("aria-checked")).toBe("mixed");

    act(() => {
      checkbox.click();
    });
    expect(onCheckedChange).toHaveBeenLastCalledWith(true, expect.anything());
    expect(checkbox.getAttribute("aria-checked")).toBe("true");

    act(() => {
      checkbox.click();
    });
    expect(onCheckedChange).toHaveBeenLastCalledWith(false, expect.anything());
    expect(checkbox.getAttribute("aria-checked")).toBe("false");
  });
});
