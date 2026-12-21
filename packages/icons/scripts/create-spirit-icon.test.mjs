import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";

import { Check } from "../dist/icons/check.js";

test("createSpiritIcon reuses frozen static SVG children across renders and preserves a11y props", () => {
  const first = Check.render({ strokeWidth: 1.75 }, null);
  const second = Check.render({ strokeWidth: 1.75, className: "size-4" }, null);

  assert.equal(first.props.className, "spirit-icon spirit-icon-check");
  assert.equal(second.props.className, "spirit-icon spirit-icon-check size-4");
  assert.equal(first.props["aria-hidden"], true);
  assert.equal(first.props.children, second.props.children);
  assert.equal(Object.isFrozen(first.props.children), true);

  const labeled = Check.render({ strokeWidth: 1.75, "aria-label": "Confirmed" }, null);
  assert.equal(labeled.props["aria-hidden"], undefined);
  assert.equal(labeled.props["aria-label"], "Confirmed");

  const extraChild = createElement("title", { key: "title" }, "Done");
  const withChild = Check.render({ strokeWidth: 1.75, children: extraChild }, null);
  assert.equal(withChild.props["aria-hidden"], undefined);
  assert.equal(withChild.props.children.length, first.props.children.length + 1);
  assert.equal(withChild.props.children.at(-1), extraChild);
});
