/** @vitest-environment jsdom */

import "./setup";

import { useRef, useState } from "react";
import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { ComposerSuggestionDropdown } from "@/components/composer-suggestion-dropdown";
import { ComposerSuggestionMenuItem } from "@/components/composer-suggestion-menu-item";
import { RADIX_OVERLAY_CLOSE_MS } from "@spiritagent/ui/overlay-motion";

class ObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal("ResizeObserver", ObserverStub);
vi.stubGlobal("IntersectionObserver", ObserverStub);

const TEST_ANCHOR = new DOMRect(120, 400, 12, 20);

function DropdownHarness({
  onDismissSpy,
  onSelectItem,
  onEditableKeyDown,
}: {
  onDismissSpy?: () => void;
  onSelectItem?: () => void;
  onEditableKeyDown?: (event: React.KeyboardEvent<HTMLTextAreaElement>) => void;
}) {
  const composerRootRef = useRef<HTMLDivElement | null>(null);
  const [active, setActive] = useState(true);

  return (
    <div>
      <button type="button" data-testid="outside-target">
        Outside area
      </button>
      <div ref={composerRootRef} data-testid="composer-root">
        <textarea data-testid="composer-editable" onKeyDown={onEditableKeyDown} />
        <button type="button" data-testid="composer-toolbar-btn">
          Attach
        </button>
        <ComposerSuggestionDropdown
          active={active}
          anchor={active ? TEST_ANCHOR : null}
          composerRootRef={composerRootRef}
          ariaLabel="Commands"
          onDismiss={() => {
            onDismissSpy?.();
            setActive(false);
          }}
        >
          <ComposerSuggestionMenuItem selected onClick={onSelectItem}>
            /help
          </ComposerSuggestionMenuItem>
        </ComposerSuggestionDropdown>
      </div>
    </div>
  );
}

afterEach(() => {
  vi.useRealTimers();
});

test("dismisses the suggestion dropdown when clicking outside the composer", async () => {
  const onDismissSpy = vi.fn();
  const { getByTestId, queryByRole } = render(<DropdownHarness onDismissSpy={onDismissSpy} />);

  await waitFor(() => {
    expect(queryByRole("menu")).not.toBeNull();
  });

  fireEvent.pointerDown(getByTestId("outside-target"));

  await waitFor(() => {
    expect(onDismissSpy).toHaveBeenCalledTimes(1);
  });

  await waitFor(
    () => {
      expect(queryByRole("menu")).toBeNull();
    },
    { timeout: RADIX_OVERLAY_CLOSE_MS + 500 },
  );
});

test("keeps the suggestion dropdown open when clicking inside the composer root", async () => {
  const onDismissSpy = vi.fn();
  const { getByTestId, queryByRole } = render(<DropdownHarness onDismissSpy={onDismissSpy} />);

  await waitFor(() => {
    expect(queryByRole("menu")).not.toBeNull();
  });

  fireEvent.pointerDown(getByTestId("composer-editable"));
  fireEvent.pointerDown(getByTestId("composer-toolbar-btn"));

  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });

  expect(onDismissSpy).not.toHaveBeenCalled();
  expect(queryByRole("menu")).not.toBeNull();
});

test("defers Escape inside the composer editable to the composer handler while dismissing Escape outside it", async () => {
  const onDismissSpy = vi.fn();
  const onEditableKeyDown = vi.fn();
  const { getByTestId, queryByRole } = render(
    <DropdownHarness onDismissSpy={onDismissSpy} onEditableKeyDown={onEditableKeyDown} />,
  );

  await waitFor(() => {
    expect(queryByRole("menu")).not.toBeNull();
  });

  const editable = getByTestId("composer-editable");
  editable.focus();
  fireEvent.keyDown(editable, { key: "Escape" });

  expect(onEditableKeyDown).toHaveBeenCalledTimes(1);
  expect(onDismissSpy).not.toHaveBeenCalled();
  expect(queryByRole("menu")).not.toBeNull();

  const toolbarBtn = getByTestId("composer-toolbar-btn");
  toolbarBtn.focus();
  fireEvent.keyDown(toolbarBtn, { key: "Escape" });

  await waitFor(() => {
    expect(onDismissSpy).toHaveBeenCalledTimes(1);
  });
});

test("selecting a suggestion menu item invokes onClick without triggering outside dismiss", async () => {
  const onDismissSpy = vi.fn();
  const onSelectItem = vi.fn();
  const { getByRole } = render(
    <DropdownHarness onDismissSpy={onDismissSpy} onSelectItem={onSelectItem} />,
  );

  await waitFor(() => {
    expect(getByRole("menuitem")).not.toBeNull();
  });

  fireEvent.click(getByRole("menuitem"));

  expect(onSelectItem).toHaveBeenCalledTimes(1);
  expect(onDismissSpy).not.toHaveBeenCalled();
});
