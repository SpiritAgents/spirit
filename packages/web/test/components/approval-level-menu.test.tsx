/** @vitest-environment jsdom */

import "./setup";

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { ApprovalLevelMenu } from "@/components/approval-level-menu";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { ApprovalLevel } from "@spiritagent/api/approval-level";

afterEach(() => {
  cleanup();
});

function renderTrigger(approvalLevel: ApprovalLevel) {
  render(
    <TooltipProvider>
      <ApprovalLevelMenu approvalLevel={approvalLevel} onApprovalLevelChange={() => {}} />
    </TooltipProvider>,
  );
  const button = screen.getByRole("button");
  const svgs = Array.from(button.querySelectorAll("svg"));
  return {
    buttonClass: button.className,
    iconClasses: svgs.map((svg) => svg.getAttribute("class") ?? ""),
  };
}

test("auto-approval trigger inherits the default muted styling instead of blue", () => {
  const defaultTrigger = renderTrigger("default");
  cleanup();
  const autoTrigger = renderTrigger("auto-approval");

  expect(autoTrigger.buttonClass).toBe(defaultTrigger.buttonClass);
  expect(autoTrigger.iconClasses[0]).toContain("text-muted-foreground/80");
  expect(autoTrigger.iconClasses[1]).toBe(defaultTrigger.iconClasses[1]);
  expect(autoTrigger.buttonClass).not.toContain("blue");
  for (const iconClass of autoTrigger.iconClasses) {
    expect(iconClass).not.toContain("blue");
  }
});

test("bypass-approval trigger keeps its yellow warning accent", () => {
  const bypassTrigger = renderTrigger("bypass-approval");

  expect(bypassTrigger.buttonClass).toContain("text-yellow-600");
  expect(bypassTrigger.iconClasses[0]).toContain("text-yellow-600");
  expect(bypassTrigger.iconClasses[1]).toContain("text-yellow-600/85");
});
