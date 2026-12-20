/** @vitest-environment jsdom */

import { act, createRef } from "react";
import { expect, it, onTestFinished } from "vitest";

import { render } from "../test/render.js";
import { ComposerRichInput, type ComposerRichInputHandle } from "./composer-rich-input.js";

it("keeps successive session references in insertion order before a line break", async () => {
  const originalRect = Range.prototype.getBoundingClientRect;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  onTestFinished(() => {
    Range.prototype.getBoundingClientRect = originalRect;
  });
  const input = createRef<ComposerRichInputHandle>();
  const container = render(
    <ComposerRichInput
      ref={input}
      segments={[{ kind: "text", value: "ab\ncd" }]}
      onSegmentsChange={() => {}}
      onElementAttachmentsChange={() => {}}
      onSelectionChange={() => {}}
    />,
  );
  const editor = container.querySelector<HTMLElement>('[contenteditable="true"]')!;
  await act(async () => {
    // The editor hydrates its initial segments in a microtask.
    await Promise.resolve();
    input.current!.focus();
  });
  await act(async () => {
    const text = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT).nextNode();
    document.getSelection()!.collapse(text, 2);
    document.dispatchEvent(new Event("selectionchange"));
  });

  const first = { path: "/one/transcript.jsonl", title: "One" };
  const second = { path: "/two/transcript.jsonl", title: "Two" };
  for (const session of [first, second]) {
    await act(async () => {
      input.current!.insertSessionReference(session);
      input.current!.focus();
    });
  }
  expect(input.current!.getSegments()).toEqual([
    { kind: "text", value: "ab" },
    { kind: "sessionReference", ...first },
    { kind: "sessionReference", ...second },
    { kind: "text", value: "\ncd" },
  ]);
});
