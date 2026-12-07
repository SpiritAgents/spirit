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

test("default trigger uses the muted styling", () => {
  const defaultTrigger = renderTrigger("default");

  expect(defaultTrigger.buttonClass).toContain("text-muted-foreground");
  expect(defaultTrigger.iconClasses[0]).toContain("text-muted-foreground/80");
  expect(defaultTrigger.iconClasses[1]).toContain("text-muted-foreground/80");
});

test("bypass-approval trigger keeps its yellow warning accent", () => {
  const bypassTrigger = renderTrigger("bypass-approval");

  expect(bypassTrigger.buttonClass).toContain("text-yellow-600");
  expect(bypassTrigger.iconClasses[0]).toContain("text-yellow-600");
  expect(bypassTrigger.iconClasses[1]).toContain("text-yellow-600/85");
});
