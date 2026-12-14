/** @vitest-environment jsdom */

import "./setup";

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

import { AppearancePreviewPicker } from "@/components/appearance-preview-picker";
import { UiTestProviders } from "./ui-test-providers";

describe("AppearancePreviewPicker responsive layout", () => {
  test("default (OOBE) size uses fluid bounded cards so 3 cards do not overflow narrow containers", () => {
    const onValueChange = vi.fn();
    render(
      <UiTestProviders>
        <AppearancePreviewPicker
          value="system"
          onValueChange={onValueChange}
          className="justify-center"
        />
      </UiTestProviders>,
    );

    const group = screen.getByRole("radiogroup");
    expect(group.className).toContain("w-full");
    expect(group.className).toContain("gap-2");
    expect(group.className).toContain("sm:gap-4");

    const radios = screen.getAllByRole("radio");
    expect(radios).toHaveLength(3);
    for (const radio of radios) {
      expect(radio.className).toContain("min-w-0");
      expect(radio.className).toContain("flex-1");
      expect(radio.className).toContain("max-w-28");
      const preview = radio.firstElementChild as HTMLElement;
      expect(preview.className).toContain("w-full");
      expect(preview.className).toContain("aspect-[28/19]");
      expect(preview.className).not.toContain("w-28");
    }

    fireEvent.click(radios[1]!);
    expect(onValueChange).toHaveBeenCalledTimes(1);
  });

  test("compact (Settings) size keeps fixed 70px preview cards with wrapping safety", () => {
    render(
      <UiTestProviders>
        <AppearancePreviewPicker value="dark" onValueChange={() => {}} size="compact" />
      </UiTestProviders>,
    );

    const group = screen.getByRole("radiogroup");
    expect(group.className).toContain("flex-wrap");
    expect(group.className).toContain("max-w-full");

    const radios = screen.getAllByRole("radio");
    expect(radios).toHaveLength(3);
    for (const radio of radios) {
      const preview = radio.firstElementChild as HTMLElement;
      expect(preview.className).toContain("w-[70px]");
      expect(preview.className).toContain("h-[47.5px]");
    }
  });
});
