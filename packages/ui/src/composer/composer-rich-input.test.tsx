/** @vitest-environment jsdom */

import { act, createRef } from "react";
import { expect, it, onTestFinished, vi } from "vitest";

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

it("moves the caret marker between adjacent chips with identical plain-text offsets", async () => {
  const originalRect = Range.prototype.getBoundingClientRect;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  onTestFinished(() => {
    Range.prototype.getBoundingClientRect = originalRect;
  });
  const container = render(
    <ComposerRichInput
      segments={[
        { kind: "skill", alias: "/review" },
        { kind: "skill", alias: "/summarize" },
        { kind: "skill", alias: "/translate" },
      ]}
      onSegmentsChange={() => {}}
      onElementAttachmentsChange={() => {}}
    />,
  );
  const editor = container.querySelector<HTMLElement>('[contenteditable="true"]')!;
  await act(async () => {
    await Promise.resolve();
    editor.focus();
  });
  const paragraph = editor.querySelector("p")!;
  const chips = paragraph.querySelectorAll("[data-lexical-decorator]");
  expect(chips).toHaveLength(3);
  for (const [start, end, expected] of [
    [1, 1, [chips[1]]],
    [2, 2, [chips[2]]],
    [1, 2, []],
    [1, 1, [chips[1]]],
    [3, 3, []],
  ] as const) {
    await act(async () => {
      document.getSelection()!.setBaseAndExtent(paragraph, start, paragraph, end);
      document.dispatchEvent(new Event("selectionchange"));
    });
    const marked = Array.from(paragraph.querySelectorAll("[data-caret-before]"));
    expect(marked).toEqual(expected);
  }
});

it("keeps the insertion point after adjacent chips when backspacing and typing", async () => {
  const originalRect = Range.prototype.getBoundingClientRect;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  onTestFinished(() => {
    Range.prototype.getBoundingClientRect = originalRect;
  });
  const input = createRef<ComposerRichInputHandle>();
  const container = render(
    <ComposerRichInput
      ref={input}
      segments={[{ kind: "text", value: "检查 /re" }]}
      onSegmentsChange={() => {}}
      onElementAttachmentsChange={() => {}}
      onSelectionChange={() => {}}
    />,
  );
  const editor = container.querySelector<HTMLElement>('[contenteditable="true"]')!;
  await act(async () => {
    await Promise.resolve();
    input.current!.focusAtEnd();
  });
  await act(async () => {
    input.current!.insertSkillChip("/review", { query: { start: 3, end: 6, raw: "/re" } });
  });
  await act(async () => {
    input.current!.insertWorkspaceFileAtCaret("README.md");
  });
  const prefix = [
    { kind: "text", value: "检查 " },
    { kind: "skill", alias: "/review" },
  ];
  expect(input.current!.getSegments()).toEqual([
    ...prefix,
    { kind: "workspaceFile", path: "README.md" },
  ]);
  await act(async () => {
    editor.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true }),
    );
  });
  await act(async () => {
    input.current!.insertPlainTextAtCaret("。");
  });
  expect(input.current!.getSegments()).toEqual([...prefix, { kind: "text", value: "。" }]);
});

it("pastes single-line and multi-line plain text without tearing down existing chip decorators", async () => {
  const originalRect = Range.prototype.getBoundingClientRect;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  const originalClipboardEvent = globalThis.ClipboardEvent;
  class SyntheticClipboardEvent extends Event {
    clipboardData: { getData: (mime: string) => string };
    constructor(
      type: string,
      init: EventInit & { clipboardData: { getData: (mime: string) => string } },
    ) {
      super(type, init);
      this.clipboardData = init.clipboardData;
    }
  }
  if (typeof globalThis.ClipboardEvent === "undefined") {
    (globalThis as unknown as Record<string, unknown>).ClipboardEvent = SyntheticClipboardEvent;
  }
  onTestFinished(() => {
    Range.prototype.getBoundingClientRect = originalRect;
    if (originalClipboardEvent === undefined) {
      delete (globalThis as unknown as Record<string, unknown>).ClipboardEvent;
    }
  });

  const input = createRef<ComposerRichInputHandle>();
  const onSegmentsChange = vi.fn();
  const container = render(
    <ComposerRichInput
      ref={input}
      segments={[
        { kind: "skill", alias: "/review" },
        { kind: "text", value: " hello" },
      ]}
      onSegmentsChange={onSegmentsChange}
      onElementAttachmentsChange={() => {}}
      onSelectionChange={() => {}}
    />,
  );
  const editor = container.querySelector<HTMLElement>('[contenteditable="true"]')!;
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    input.current!.focusAtEnd();
    await Promise.resolve();
  });
  await act(async () => {
    const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
    let lastText: Node | null = null;
    while (walker.nextNode()) {
      lastText = walker.currentNode;
    }
    if (lastText) {
      document.getSelection()!.collapse(lastText, lastText.textContent?.length ?? 0);
      document.dispatchEvent(new Event("selectionchange"));
    }
    await Promise.resolve();
  });

  const chipDecoratorBefore = editor.querySelector('[data-lexical-decorator="true"]');
  expect(chipDecoratorBefore).not.toBeNull();
  onSegmentsChange.mockClear();

  const dispatchPlainPaste = async (plain: string) => {
    await act(async () => {
      const event = new (globalThis.ClipboardEvent as unknown as typeof SyntheticClipboardEvent)(
        "paste",
        {
          bubbles: true,
          cancelable: true,
          clipboardData: {
            getData: (mime: string) => (mime === "text/plain" ? plain : ""),
          },
        },
      );
      editor.dispatchEvent(event);
      await Promise.resolve();
    });
  };

  await dispatchPlainPaste(" world");
  expect(editor.querySelector('[data-lexical-decorator="true"]')).toBe(chipDecoratorBefore);
  expect(input.current!.getSegments()).toEqual([
    { kind: "skill", alias: "/review" },
    { kind: "text", value: " hello world" },
  ]);

  await dispatchPlainPaste("\r\nline 2\nline 3");
  expect(editor.querySelector('[data-lexical-decorator="true"]')).toBe(chipDecoratorBefore);
  expect(input.current!.getSegments()).toEqual([
    { kind: "skill", alias: "/review" },
    { kind: "text", value: " hello world\nline 2\nline 3" },
  ]);
});

it("does not emit onSegmentsChange on pure selection changes and deduplicates selection reports", async () => {
  const originalRect = Range.prototype.getBoundingClientRect;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  onTestFinished(() => {
    Range.prototype.getBoundingClientRect = originalRect;
  });

  const input = createRef<ComposerRichInputHandle>();
  const onSegmentsChange = vi.fn();
  const onSelectionChange = vi.fn();
  const container = render(
    <ComposerRichInput
      ref={input}
      segments={[{ kind: "text", value: "abcdef" }]}
      onSegmentsChange={onSegmentsChange}
      onElementAttachmentsChange={() => {}}
      onSelectionChange={onSelectionChange}
    />,
  );
  const editor = container.querySelector<HTMLElement>('[contenteditable="true"]')!;
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    input.current!.focusAtEnd();
  });
  onSegmentsChange.mockClear();
  onSelectionChange.mockClear();

  const text = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT).nextNode()!;
  await act(async () => {
    document.getSelection()!.collapse(text, 3);
    document.dispatchEvent(new Event("selectionchange"));
    document.dispatchEvent(new Event("selectionchange"));
    editor.dispatchEvent(new KeyboardEvent("keyup", { key: "ArrowRight", bubbles: true }));
    editor.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    await Promise.resolve();
  });

  expect(onSegmentsChange).not.toHaveBeenCalled();
  expect(onSelectionChange).toHaveBeenCalledTimes(1);
  expect(onSelectionChange).toHaveBeenLastCalledWith(3);
});

it("reports the updated selection offset when IME composition commits", async () => {
  const originalRect = Range.prototype.getBoundingClientRect;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  onTestFinished(() => {
    Range.prototype.getBoundingClientRect = originalRect;
  });

  const input = createRef<ComposerRichInputHandle>();
  const onSelectionChange = vi.fn();
  const container = render(
    <ComposerRichInput
      ref={input}
      segments={[{ kind: "text", value: "@" }]}
      onSegmentsChange={() => {}}
      onElementAttachmentsChange={() => {}}
      onSelectionChange={onSelectionChange}
    />,
  );
  const editor = container.querySelector<HTMLElement>('[contenteditable="true"]')!;
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    input.current!.focusAtEnd();
    await Promise.resolve();
  });
  onSelectionChange.mockClear();

  await act(async () => {
    editor.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    await Promise.resolve();
  });
  onSelectionChange.mockClear();

  await act(async () => {
    const text = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT).nextNode()!;
    text.textContent = "@中文";
    document.getSelection()!.collapse(text, 3);
    document.dispatchEvent(new Event("selectionchange"));
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(onSelectionChange).not.toHaveBeenCalled();

  await act(async () => {
    editor.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    await Promise.resolve();
  });
  expect(onSelectionChange).toHaveBeenCalledWith(3);
});

it("reports the caret against the committed text after the composer rerenders", async () => {
  const originalRect = Range.prototype.getBoundingClientRect;
  Range.prototype.getBoundingClientRect = () => new DOMRect(15, 20, 0, 14);
  onTestFinished(() => {
    Range.prototype.getBoundingClientRect = originalRect;
  });
  const input = createRef<ComposerRichInputHandle>();
  const onSelectionChange = vi.fn();
  const segments = [{ kind: "text" as const, value: "a" }];
  const mount = () =>
    render(
      <ComposerRichInput
        ref={input}
        segments={segments}
        onSegmentsChange={() => {}}
        onElementAttachmentsChange={() => {}}
        onSelectionChange={onSelectionChange}
      />,
    );
  const container = mount();
  await act(async () => {
    await Promise.resolve();
    input.current!.focusAtEnd();
  });
  mount();
  const editor = container.querySelector<HTMLElement>('[contenteditable="true"]')!;
  const text = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT).nextNode()!;
  await act(async () => {
    text.textContent = "a @";
    document.getSelection()!.collapse(text, 3);
    editor.dispatchEvent(
      new InputEvent("input", { inputType: "insertText", data: " @", bubbles: true }),
    );
  });
  expect(input.current!.getSegments()).toEqual([{ kind: "text", value: "a @" }]);
  expect(onSelectionChange).toHaveBeenLastCalledWith(3);
});

function predictionHarness(spaceLabel?: string) {
  const originalRect = Range.prototype.getBoundingClientRect;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  onTestFinished(() => {
    Range.prototype.getBoundingClientRect = originalRect;
  });
  const input = createRef<ComposerRichInputHandle>();
  const onChange = vi.fn();
  const onDismiss = vi.fn();
  const suggestion = "/compact";
  const renderInput = (visible: boolean) =>
    render(
      <ComposerRichInput
        ref={input}
        segments={[{ kind: "text", value: "" }]}
        onSegmentsChange={onChange}
        onElementAttachmentsChange={() => {}}
        placeholder="Message"
        prediction={
          visible
            ? { suggestion, onDismiss, acceptLabel: "Accept Prediction", spaceLabel }
            : undefined
        }
      />,
    );
  const container = renderInput(true);
  const editor = container.querySelector<HTMLElement>('[contenteditable="true"]')!;
  const key = async (key: string, init?: KeyboardEventInit) => {
    const event = new KeyboardEvent("keydown", { key, cancelable: true, bubbles: true, ...init });
    await act(async () => {
      editor.dispatchEvent(event);
    });
    return event.defaultPrevented;
  };
  return { editor, input, key, container, onChange, onDismiss, suggestion };
}

it("keeps predictions outside the editor until explicit acceptance and preserves literal commands", async () => {
  const { editor, input, key, container, onChange, suggestion } = predictionHarness();
  await act(async () => editor.focus());
  expect(editor.textContent).toBe("");
  expect(editor.getAttribute("aria-label")).toBe("Message");
  expect(document.getElementById(editor.getAttribute("aria-describedby")!)?.textContent).toBe(
    suggestion,
  );
  expect(await key("Tab")).toBe(false);
  expect(await key("ArrowRight", { shiftKey: true })).toBe(false);
  expect(await key("ArrowRight", { isComposing: true })).toBe(false);
  expect(await key(" ")).toBe(false);
  expect(onChange).not.toHaveBeenCalled();
  expect(await key("ArrowRight")).toBe(true);
  expect(input.current!.getSegments()).toEqual([
    { kind: "text", value: suggestion, literal: true },
  ]);
  expect(onChange).toHaveBeenCalledTimes(1);
  expect(container.querySelector("button")).toBeNull();
  expect(editor.textContent).toBe(suggestion);
  await act(async () => input.current!.setSegments([{ kind: "text", value: "" }]));
  expect(container.querySelector("button")).not.toBeNull();
});

it("keeps an edited prediction literal until the draft is cleared or replaced", async () => {
  const { editor, input, key, onChange, suggestion } = predictionHarness();
  await act(async () => editor.focus());
  await key("ArrowRight");
  await act(async () => {
    const text = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT).nextNode()!;
    text.textContent = suggestion + " ";
    document.getSelection()!.collapse(text, text.textContent.length);
    editor.dispatchEvent(
      new InputEvent("input", { inputType: "insertText", data: " ", bubbles: true }),
    );
  });
  expect(onChange).toHaveBeenLastCalledWith([
    { kind: "text", value: suggestion + " ", literal: true },
  ]);
  await act(async () => input.current!.setSegments([{ kind: "text", value: suggestion }]));
  expect(input.current!.getSegments()).toEqual([{ kind: "text", value: suggestion }]);
  await act(async () => input.current!.setSegments([]));
  await key("ArrowRight");
  await act(async () => {
    const text = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT).nextNode()!;
    text.textContent = "";
    document.getSelection()!.collapse(text, 0);
    editor.dispatchEvent(
      new InputEvent("input", { inputType: "deleteContentBackward", bubbles: true }),
    );
  });
  expect(input.current!.getSegments()).toEqual([{ kind: "text", value: "" }]);
  await act(async () => input.current!.insertPlainTextAtCaret(suggestion));
  expect(input.current!.getSegments()).toEqual([{ kind: "text", value: suggestion }]);
});

it("dismisses the prediction before Escape reaches the host and returns button focus to the editor", async () => {
  const { editor, key, container, onDismiss, onChange } = predictionHarness();
  await act(async () => editor.focus());
  expect(await key("Escape")).toBe(true);
  expect(document.activeElement).toBe(editor);
  const button = container.querySelector("button")!;
  await act(async () => {
    button.focus();
    button.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
  });
  expect(onDismiss).toHaveBeenCalledTimes(2);
  expect(document.activeElement).toBe(editor);
  expect(onChange).not.toHaveBeenCalled();
});

it("accepts mobile insertText space, leaving composition and paste alone", async () => {
  const { editor, key, input, onChange, suggestion } = predictionHarness("Space");
  await act(async () => editor.focus());
  expect(await key("ArrowRight")).toBe(false);
  const before = async (inputType: string, isComposing = false) => {
    const event = new InputEvent("beforeinput", {
      bubbles: true,
      cancelable: true,
      inputType,
      isComposing,
      data: " ",
    });
    await act(async () => {
      editor.dispatchEvent(event);
    });
    return event.defaultPrevented;
  };
  await before("insertText", true);
  await before("insertFromPaste");
  expect(onChange).not.toHaveBeenCalled();
  expect(await before("insertText")).toBe(true);
  expect(input.current!.getSegments()[0]).toMatchObject({ value: suggestion });
});
