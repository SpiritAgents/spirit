/**
 * In-page input for one element, run with Runtime.callFunctionOn (`this` is the element).
 *
 * Desktop browser tabs are <webview> guests: CDP Input.* events are routed through the Spirit
 * window, so they miss background or collapsed tabs and keyboard input can land in whichever
 * Spirit control has focus. Input is therefore synthesized inside the page: pointer, mouse,
 * keyboard, and drag events with the browser's default actions applied where scripts cannot
 * trigger them. Events are untrusted (`isTrusted: false`); pages that require trusted input or
 * a user activation (for example to open a popup) may ignore them.
 *
 * The function must stay self-contained: it is serialized with `toString()`.
 */
export function pageInput(
  target: Element,
  action: string,
  options: Record<string, unknown>,
): unknown {
  const el = target as HTMLElement;
  const doc = el.ownerDocument;
  const win = doc.defaultView as Window & typeof globalThis;
  // Hover state outlives one call; a registered symbol keeps it off page-visible property names.
  const hoverStore = win as unknown as Record<symbol, Element[] | undefined>;
  const HOVERED = Symbol.for("spirit.browser.hovered");
  const modifiers = (options.modifiers as string[] | undefined) ?? [];
  const keyState = {
    altKey: modifiers.includes("Alt"),
    ctrlKey: modifiers.includes("Control"),
    metaKey: modifiers.includes("Meta"),
    shiftKey: modifiers.includes("Shift"),
  };

  const composedContains = (outer: Node, inner: Node | null): boolean => {
    for (let node: Node | null = inner; node; node = node.parentNode ?? (node as ShadowRoot).host) {
      if (node === outer) return true;
    }
    return false;
  };

  const describe = (node: Element | null): string =>
    node ? node.outerHTML.slice(0, 160) : "nothing";

  /** Scrolls the element into view and returns a visible point that hits it. */
  const pointOf = (target: Element): { x: number; y: number; hit: Element } => {
    target.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    const rect = target.getBoundingClientRect();
    const left = Math.max(rect.left, 0);
    const top = Math.max(rect.top, 0);
    const right = Math.min(rect.right, win.innerWidth);
    const bottom = Math.min(rect.bottom, win.innerHeight);
    if (right - left < 1 || bottom - top < 1) {
      throw new Error("The element is not visible (zero size or outside the page).");
    }
    const x = (left + right) / 2;
    const y = (top + bottom) / 2;
    // The document hit stops at shadow hosts, so descend before checking what the point hits.
    let hit = doc.elementFromPoint(x, y);
    while (hit?.shadowRoot) {
      const inner = hit.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === hit) break;
      hit = inner;
    }
    if (!hit || !composedContains(target, hit)) {
      throw new Error(
        `The element is covered by another element at that point: ${describe(hit)}. Close the overlay or scroll first.`,
      );
    }
    return { x, y, hit };
  };

  const buttonIndex = (name: unknown) => (name === "right" ? 2 : name === "middle" ? 1 : 0);
  const buttonsMask = (index: number) => (index === 2 ? 2 : index === 1 ? 4 : 1);

  const mouse = (
    target: Element,
    type: string,
    x: number,
    y: number,
    extra: Record<string, unknown> = {},
  ): boolean => {
    const init = {
      bubbles: !["mouseenter", "mouseleave", "pointerenter", "pointerleave"].includes(type),
      cancelable: true,
      composed: true,
      clientX: x,
      clientY: y,
      screenX: x,
      screenY: y,
      view: win,
      ...keyState,
      ...extra,
    };
    const event = type.startsWith("pointer")
      ? new PointerEvent(type, { pointerId: 1, pointerType: "mouse", isPrimary: true, ...init })
      : new MouseEvent(type, init);
    return target.dispatchEvent(event);
  };

  const focusable = (target: Element): HTMLElement | null =>
    target.closest(
      "a[href], button, input, select, textarea, summary, [tabindex], [contenteditable]:not([contenteditable=false])",
    ) as HTMLElement | null;

  const hoverAt = (target: Element, x: number, y: number) => {
    const chain: Element[] = [];
    for (let node: Element | null = target; node; node = node.parentElement) chain.unshift(node);
    const previous = hoverStore[HOVERED] ?? [];
    for (const left of previous.filter((node) => !chain.includes(node)).reverse()) {
      mouse(left, "pointerleave", x, y);
      mouse(left, "mouseleave", x, y);
    }
    mouse(target, "pointerover", x, y);
    mouse(target, "mouseover", x, y);
    for (const entered of chain.filter((node) => !previous.includes(node))) {
      mouse(entered, "pointerenter", x, y);
      mouse(entered, "mouseenter", x, y);
    }
    hoverStore[HOVERED] = chain;
    mouse(target, "pointermove", x, y);
    mouse(target, "mousemove", x, y);
  };

  const isTextField = (target: Element): target is HTMLInputElement | HTMLTextAreaElement =>
    target instanceof win.HTMLTextAreaElement ||
    (target instanceof win.HTMLInputElement &&
      ["text", "search", "url", "tel", "password", "email", "number", ""].includes(target.type));

  const valueSetter = (target: HTMLInputElement | HTMLTextAreaElement) =>
    Object.getOwnPropertyDescriptor(
      target instanceof win.HTMLTextAreaElement
        ? win.HTMLTextAreaElement.prototype
        : win.HTMLInputElement.prototype,
      "value",
    )!.set!;

  const inputEvent = (target: Element, inputType: string, data: string | null) =>
    target.dispatchEvent(
      new InputEvent("input", { bubbles: true, composed: true, inputType, data }),
    );

  /** Replaces the selection of the focused text control with `text`, as typing would. */
  const insertText = (target: Element, text: string) => {
    if (isTextField(target)) {
      const before = target.dispatchEvent(
        new InputEvent("beforeinput", {
          bubbles: true,
          cancelable: true,
          composed: true,
          inputType: "insertText",
          data: text,
        }),
      );
      if (!before) return;
      const start = target.selectionStart ?? target.value.length;
      const end = target.selectionEnd ?? target.value.length;
      const next = target.value.slice(0, start) + text + target.value.slice(end);
      valueSetter(target).call(target, next);
      try {
        target.setSelectionRange(start + text.length, start + text.length);
      } catch {
        // Some input types (email, number) have no selection API.
      }
      inputEvent(target, "insertText", text);
      return;
    }
    if ((target as HTMLElement).isContentEditable) {
      doc.execCommand("insertText", false, text);
    }
  };

  const deleteText = (target: Element, forward: boolean) => {
    if (isTextField(target)) {
      let start = target.selectionStart ?? target.value.length;
      let end = target.selectionEnd ?? target.value.length;
      if (start === end) {
        if (forward) end = Math.min(target.value.length, end + 1);
        else start = Math.max(0, start - 1);
      }
      valueSetter(target).call(target, target.value.slice(0, start) + target.value.slice(end));
      try {
        target.setSelectionRange(start, start);
      } catch {
        // No selection API on this input type.
      }
      inputEvent(target, forward ? "deleteContentForward" : "deleteContentBackward", null);
      return;
    }
    if ((target as HTMLElement).isContentEditable) {
      doc.execCommand(forward ? "forwardDelete" : "delete");
    }
  };

  const tabbables = () =>
    [
      ...doc.querySelectorAll<HTMLElement>(
        "a[href], button, input, select, textarea, summary, [tabindex], [contenteditable]",
      ),
    ].filter(
      (node) =>
        node.tabIndex >= 0 &&
        !(node as HTMLButtonElement).disabled &&
        node.getClientRects().length > 0,
    );

  const click = (target: Element, x: number, y: number, button: number, count: number) => {
    hoverAt(target, x, y);
    for (let detail = 1; detail <= count; detail += 1) {
      const down = { button, buttons: buttonsMask(button), detail };
      const up = { button, buttons: 0, detail };
      const pointerDown = mouse(target, "pointerdown", x, y, down);
      const mouseDown = pointerDown && mouse(target, "mousedown", x, y, down);
      if (mouseDown && button === 0) focusable(target)?.focus({ preventScroll: true });
      mouse(target, "pointerup", x, y, up);
      mouse(target, "mouseup", x, y, up);
      if (button === 0) mouse(target, "click", x, y, up);
      else if (button === 1) mouse(target, "auxclick", x, y, up);
      else mouse(target, "contextmenu", x, y, up);
    }
    if (count === 2 && button === 0) mouse(target, "dblclick", x, y, { button, detail: 2 });
  };

  const keyCodeOf = (key: string, code: string): number => {
    const named: Record<string, number> = {
      Enter: 13,
      Tab: 9,
      Escape: 27,
      Backspace: 8,
      Delete: 46,
      " ": 32,
      ArrowLeft: 37,
      ArrowUp: 38,
      ArrowRight: 39,
      ArrowDown: 40,
      Home: 36,
      End: 35,
      PageUp: 33,
      PageDown: 34,
    };
    if (named[key] !== undefined) return named[key]!;
    if (key.length === 1) return key.toUpperCase().charCodeAt(0);
    const fn = /^F(\d+)$/u.exec(code);
    return fn ? 111 + Number(fn[1]) : 0;
  };

  const keyEvent = (target: Element, type: string, key: string, code: string): boolean => {
    const event = new KeyboardEvent(type, {
      bubbles: true,
      cancelable: true,
      composed: true,
      key,
      code,
      view: win,
      ...keyState,
    });
    const legacy = keyCodeOf(key, code);
    Object.defineProperty(event, "keyCode", { get: () => legacy });
    Object.defineProperty(event, "which", { get: () => legacy });
    return target.dispatchEvent(event);
  };

  /** Default action of a key the page did not cancel. */
  const keyDefault = (target: Element, key: string) => {
    const shortcut = keyState.ctrlKey || keyState.metaKey;
    if (shortcut && key.toLowerCase() === "a") {
      if (isTextField(target)) target.select();
      else win.getSelection()?.selectAllChildren(doc.body);
      return;
    }
    if (shortcut || keyState.altKey) return;
    if (key === "Enter") {
      if (target instanceof win.HTMLTextAreaElement || (target as HTMLElement).isContentEditable) {
        insertText(target, "\n");
      } else if (target instanceof win.HTMLInputElement && target.form) {
        target.form.requestSubmit();
      } else if (
        target instanceof win.HTMLAnchorElement ||
        target instanceof win.HTMLButtonElement
      ) {
        (target as HTMLElement).click();
      }
      return;
    }
    if (key === " ") {
      if (
        target instanceof win.HTMLButtonElement ||
        (target instanceof win.HTMLInputElement &&
          ["checkbox", "radio", "button", "submit"].includes(target.type))
      ) {
        (target as HTMLElement).click();
        return;
      }
      if (isTextField(target) || (target as HTMLElement).isContentEditable) insertText(target, " ");
      return;
    }
    if (key === "Backspace" || key === "Delete") {
      deleteText(target, key === "Delete");
      return;
    }
    if (key === "Tab") {
      const order = tabbables();
      const index = order.indexOf(target as HTMLElement);
      const next = order[(index + (keyState.shiftKey ? -1 : 1) + order.length) % order.length];
      next?.focus();
      return;
    }
    if (key.length === 1 && (isTextField(target) || (target as HTMLElement).isContentEditable)) {
      insertText(target, key);
    }
  };

  const press = (key: string, code: string) => {
    const target = (doc.activeElement ?? doc.body) as Element;
    const proceed = keyEvent(target, "keydown", key, code);
    if (proceed && key.length === 1 && !keyState.ctrlKey && !keyState.metaKey) {
      keyEvent(target, "keypress", key, code);
    }
    if (proceed) keyDefault(target, key);
    keyEvent((doc.activeElement ?? doc.body) as Element, "keyup", key, code);
  };

  const scrollTarget = (start: Element | null): Element => {
    for (let node = start; node && node !== doc.body; node = node.parentElement) {
      const style = win.getComputedStyle(node);
      if (
        /(auto|scroll|overlay)/u.test(style.overflowY + style.overflowX) &&
        (node.scrollHeight > node.clientHeight || node.scrollWidth > node.clientWidth)
      ) {
        return node;
      }
    }
    return doc.scrollingElement ?? doc.documentElement;
  };

  switch (action) {
    case "click": {
      const { x, y, hit } = pointOf(el);
      click(hit, x, y, buttonIndex(options.button), options.count === 2 ? 2 : 1);
      return null;
    }
    case "hover": {
      const { x, y, hit } = pointOf(el);
      hoverAt(hit, x, y);
      return null;
    }
    case "focus":
      el.focus();
      return null;
    case "press":
      if (options.focus) el.focus();
      press(String(options.key), String(options.code ?? ""));
      return null;
    case "type": {
      if (options.focus) el.focus();
      for (const char of String(options.text)) {
        if (char === "\n") press("Enter", "Enter");
        else press(char, "");
      }
      return null;
    }
    case "fill": {
      const value = String(options.value);
      if (el instanceof win.HTMLSelectElement) throw new Error("Use select for dropdowns.");
      if (el instanceof win.HTMLInputElement) {
        if (el.type === "checkbox" || el.type === "radio") {
          throw new Error("Use check for checkboxes and radio buttons.");
        }
        if (el.type === "file") throw new Error("Use files.upload for file inputs.");
      }
      const field = el instanceof win.HTMLInputElement || el instanceof win.HTMLTextAreaElement;
      if (!field && !el.isContentEditable) {
        throw new Error("The element is not editable. Use a text field ref.");
      }
      if ((el as HTMLInputElement).disabled || (el as HTMLInputElement).readOnly) {
        throw new Error("The field is disabled or read-only.");
      }
      el.focus();
      if (field) {
        valueSetter(el).call(el, value);
        inputEvent(el, "insertReplacementText", value);
      } else {
        win.getSelection()?.selectAllChildren(el);
        if (value) doc.execCommand("insertText", false, value);
        else doc.execCommand("delete");
      }
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return null;
    }
    case "scroll": {
      const dx = Number(options.deltaX ?? 0);
      const dy = Number(options.deltaY ?? 0);
      const origin = options.atElement ? pointOf(el) : undefined;
      const start = origin
        ? origin.hit
        : doc.elementFromPoint(win.innerWidth / 2, win.innerHeight / 2);
      const wheel = new WheelEvent("wheel", {
        bubbles: true,
        cancelable: true,
        composed: true,
        deltaX: dx,
        deltaY: dy,
        clientX: origin?.x ?? win.innerWidth / 2,
        clientY: origin?.y ?? win.innerHeight / 2,
      });
      if ((start ?? doc.body).dispatchEvent(wheel)) {
        scrollTarget(start).scrollBy({ left: dx, top: dy, behavior: "instant" });
      }
      return { x: win.scrollX, y: win.scrollY };
    }
    case "drag": {
      const to = options.to as Element;
      const from = pointOf(el);
      const draggable = el.closest("[draggable=true], a[href], img");
      if (draggable) {
        const transfer = new DataTransfer();
        const dragEvent = (target: Element, type: string, x: number, y: number) =>
          target.dispatchEvent(
            new DragEvent(type, {
              bubbles: true,
              cancelable: true,
              composed: true,
              clientX: x,
              clientY: y,
              dataTransfer: transfer,
            }),
          );
        if (!dragEvent(draggable, "dragstart", from.x, from.y)) return { dropped: false };
        const target = pointOf(to);
        dragEvent(target.hit, "dragenter", target.x, target.y);
        const accepted = !dragEvent(target.hit, "dragover", target.x, target.y);
        if (accepted) dragEvent(target.hit, "drop", target.x, target.y);
        dragEvent(draggable, "dragend", target.x, target.y);
        return { dropped: accepted };
      }
      mouse(from.hit, "pointerdown", from.x, from.y, { buttons: 1 });
      mouse(from.hit, "mousedown", from.x, from.y, { buttons: 1 });
      const target = pointOf(to);
      for (let step = 1; step <= 8; step += 1) {
        const x = from.x + ((target.x - from.x) * step) / 8;
        const y = from.y + ((target.y - from.y) * step) / 8;
        const over = doc.elementFromPoint(x, y) ?? target.hit;
        mouse(over, "pointermove", x, y, { buttons: 1 });
        mouse(over, "mousemove", x, y, { buttons: 1 });
      }
      mouse(target.hit, "pointerup", target.x, target.y);
      mouse(target.hit, "mouseup", target.x, target.y);
      return { dropped: true };
    }
    case "drop-files": {
      const transfer = new DataTransfer();
      for (const file of options.files as Array<{ name: string; type: string; base64: string }>) {
        const bytes = Uint8Array.from(atob(file.base64), (char) => char.charCodeAt(0));
        transfer.items.add(new File([bytes], file.name, { type: file.type }));
      }
      const { x, y, hit } = pointOf(el);
      for (const type of ["dragenter", "dragover", "drop"]) {
        hit.dispatchEvent(
          new DragEvent(type, {
            bubbles: true,
            cancelable: true,
            composed: true,
            clientX: x,
            clientY: y,
            dataTransfer: transfer,
          }),
        );
      }
      return null;
    }
    default:
      throw new Error(`Unknown input action ${action}.`);
  }
}
