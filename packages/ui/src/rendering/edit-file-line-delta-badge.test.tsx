/** @vitest-environment jsdom */

import { expect, it } from "vitest";

import { accessibleText, render } from "../test/render.js";
import { EditFileLineDeltaBadge } from "./edit-file-line-delta-badge.js";

it("announces each non-zero count once as the line delta changes", () => {
  const update = (added: number, removed: number) =>
    render(<EditFileLineDeltaBadge delta={{ added, removed }} />);

  expect(accessibleText(update(12, 4))).toBe("+12 -4");
  expect(accessibleText(update(7, 0))).toBe("+7");
  expect(accessibleText(update(0, 3))).toBe("-3");
  expect(update(0, 0).firstChild).toBeNull();
});
