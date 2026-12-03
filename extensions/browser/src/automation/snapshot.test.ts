import assert from "node:assert/strict";
import { test } from "vitest";

import type { CdpAXNode } from "./cdp.js";
import { parseKeyChord } from "./keys.js";
import { ElementRefs, isElementRef, renderAccessibilitySnapshot } from "./snapshot.js";

function node(
  nodeId: string,
  role: string,
  name: string,
  extra: Partial<CdpAXNode> = {},
): CdpAXNode {
  return {
    nodeId,
    ignored: false,
    role: { value: role },
    name: { value: name },
    ...extra,
  };
}

const tree: CdpAXNode[] = [
  node("1", "RootWebArea", "Checkout", { childIds: ["2", "3"], backendDOMNodeId: 1 }),
  node("2", "heading", "Shipping", {
    parentId: "1",
    childIds: ["4"],
    backendDOMNodeId: 10,
    properties: [{ name: "level", value: { value: 2 } }],
  }),
  node("4", "StaticText", "Shipping", { parentId: "2" }),
  node("3", "generic", "", { parentId: "1", childIds: ["5", "6", "7"], backendDOMNodeId: 11 }),
  node("5", "textbox", "Email", {
    parentId: "3",
    backendDOMNodeId: 12,
    value: { value: "dev@example.com" },
    properties: [{ name: "required", value: { value: true } }],
  }),
  node("6", "checkbox", "Gift wrap", {
    parentId: "3",
    backendDOMNodeId: 13,
    properties: [{ name: "checked", value: { value: "true" } }],
  }),
  node("7", "button", "Pay", {
    parentId: "3",
    backendDOMNodeId: 14,
    properties: [{ name: "disabled", value: { value: true } }],
  }),
];

test("renders an indented tree with stable refs and states", () => {
  const refs = new ElementRefs();
  const first = renderAccessibilitySnapshot(tree, { refs, frameId: "main", maxChars: 10_000 });
  assert.equal(
    first.text,
    [
      '- document "Checkout"',
      '  - heading "Shipping" [level=2] [ref=e1]',
      '  - textbox "Email" [required] [ref=e2]: "dev@example.com"',
      '  - checkbox "Gift wrap" [checked] [ref=e3]',
      '  - button "Pay" [disabled] [ref=e4]',
    ].join("\n"),
  );
  const second = renderAccessibilitySnapshot(tree, { refs, frameId: "main", maxChars: 10_000 });
  assert.equal(second.text, first.text);
  assert.deepEqual(refs.resolve("e2"), { backendNodeId: 12, frameId: "main" });
  assert.equal(refs.resolve("e9"), undefined);
  assert.equal(isElementRef("e12"), true);
  assert.equal(isElementRef("e0"), false);
});

test("lists only controls in interactive mode and truncates on line boundaries", () => {
  const refs = new ElementRefs();
  const interactive = renderAccessibilitySnapshot(tree, {
    refs,
    frameId: "main",
    interactive: true,
    maxChars: 10_000,
  });
  assert.deepEqual(interactive.text.split("\n"), [
    '- textbox "Email" [required] [ref=e1]: "dev@example.com"',
    '- checkbox "Gift wrap" [checked] [ref=e2]',
    '- button "Pay" [disabled] [ref=e3]',
  ]);
  const truncated = renderAccessibilitySnapshot(tree, { refs, frameId: "main", maxChars: 70 });
  assert.equal(truncated.truncated, true);
  assert.equal(truncated.text.split("\n").length, 2);
});

test("scopes a snapshot to one element subtree", () => {
  const refs = new ElementRefs();
  const scoped = renderAccessibilitySnapshot(tree, {
    refs,
    frameId: "main",
    rootBackendNodeId: 13,
    maxChars: 10_000,
  });
  assert.equal(scoped.rootFound, true);
  assert.equal(scoped.text, '- checkbox "Gift wrap" [checked] [ref=e1]');
  const missing = renderAccessibilitySnapshot(tree, {
    refs,
    frameId: "main",
    rootBackendNodeId: 999,
    maxChars: 10_000,
  });
  assert.equal(missing.rootFound, false);
});

test("parses key chords and refuses clipboard shortcuts", () => {
  assert.deepEqual(parseKeyChord("Control+Shift+ArrowDown").modifiers, ["Control", "Shift"]);
  assert.equal(parseKeyChord("enter").key.key, "Enter");
  assert.equal(parseKeyChord("Meta+A").key.code, "KeyA");
  assert.equal(parseKeyChord("Meta+K").key.key, "k");
  assert.equal(parseKeyChord("Meta+Shift+k").key.key, "K");
  assert.throws(() => parseKeyChord("Meta+V"), /clipboard or app shortcut/);
  assert.throws(() => parseKeyChord("Hyper+A"), /Unknown modifier/);
});
