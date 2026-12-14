/** @vitest-environment jsdom */

import "./setup";

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { ComposerChangesCard } from "@/components/composer-changes-card";
import { ComposerContextUsageRing } from "@/components/composer-context-usage-ring";
import { TooltipProvider } from "@spiritagent/ui/tooltip";

afterEach(() => {
  cleanup();
});

describe("ComposerContextUsageRing", () => {
  test("clamps SVG stroke-dashoffset to [0, circumference] when percent exceeds 100 or is negative", () => {
    const { container, rerender } = render(
      <TooltipProvider>
        <ComposerContextUsageRing
          usage={{ inputTokens: 218_000, contextLength: 200_000, percent: 109 }}
        />
      </TooltipProvider>,
    );

    const getProgressCircle = () => container.querySelectorAll("circle")[1]!;
    const circumference = Number(getProgressCircle().getAttribute("stroke-dasharray"));
    expect(circumference).toBeGreaterThan(0);
    expect(Number(getProgressCircle().getAttribute("stroke-dashoffset"))).toBe(0);

    rerender(
      <TooltipProvider>
        <ComposerContextUsageRing
          usage={{ inputTokens: 0, contextLength: 200_000, percent: -15 }}
        />
      </TooltipProvider>,
    );
    expect(Number(getProgressCircle().getAttribute("stroke-dashoffset"))).toBeCloseTo(
      circumference,
      5,
    );

    rerender(
      <TooltipProvider>
        <ComposerContextUsageRing
          usage={{ inputTokens: 100_000, contextLength: 200_000, percent: 50 }}
        />
      </TooltipProvider>,
    );
    expect(Number(getProgressCircle().getAttribute("stroke-dashoffset"))).toBeCloseTo(
      circumference / 2,
      5,
    );
  });
});

describe("ComposerChangesCard", () => {
  test("includes keyboard focus-visible ring classes on the button", () => {
    render(<ComposerChangesCard delta={{ added: 12, removed: 4 }} onOpenGitTab={vi.fn()} />);

    const button = screen.getByRole("button");
    expect(button.className).toContain("focus-visible:outline-none");
    expect(button.className).toContain("focus-visible:ring-2");
    expect(button.className).toContain("focus-visible:ring-ring/50");
  });
});
