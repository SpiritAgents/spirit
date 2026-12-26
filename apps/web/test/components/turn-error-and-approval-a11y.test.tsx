/** @vitest-environment jsdom */

import "./setup";

import { render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

import { TurnErrorMessageCard } from "@/components/conversation/turn-error-message-card";
import { PendingApprovalCard } from "@/components/pending-approval-card";
import i18n from "@/lib/i18n";
import { TooltipProvider } from "@spiritagent/ui/tooltip";
import type { PendingToolApprovalSnapshot } from "@spiritagent/api/types";
import { UiTestProviders } from "./ui-test-providers";

const sampleApproval: PendingToolApprovalSnapshot = {
  requestId: "approval-1",
  toolName: "run_shell",
  prompt: "Run workspace test command",
  shellCommand: "pnpm test",
};

describe("TurnErrorMessageCard live region semantics", () => {
  test("renders role='alert' for failed turns and role='status' while retrying", () => {
    const { rerender } = render(<TurnErrorMessageCard content="Request failed" />);

    const alertCard = screen.getByRole("alert");
    expect(alertCard.textContent).toContain("Request failed");

    rerender(
      <TurnErrorMessageCard content="Request failed" retry={{ attempt: 2, maxAttempts: 4 }} />,
    );

    screen.getByRole("status");
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("PendingApprovalCard", () => {
  test("offers only one-time approval and denial for an unclassified agent request", () => {
    const submit = vi.fn();
    render(
      <UiTestProviders>
        <TooltipProvider>
          <PendingApprovalCard
            pendingApproval={{ toolName: "Inspect workspace", prompt: "", oneTimeOnly: true }}
            approvalGuidance=""
            onApprovalGuidanceChange={vi.fn()}
            onSubmitApproval={submit}
            approveBusy={false}
          />
        </TooltipProvider>
      </UiTestProviders>,
    );
    const actions = screen.getAllByRole("button");
    expect(actions).toHaveLength(2);
    actions.forEach((action) => action.click());
    expect(submit.mock.calls).toEqual([[{ kind: "allow" }], [{ kind: "deny" }]]);
    expect(screen.queryByRole("textbox")).toBeNull();
  });
  test.each([undefined, "default", "bypass-approval"] as const)(
    "shows a hook reason and the original request once with approval level %s",
    (requestedApprovalLevel) => {
      const pendingApproval = {
        toolName: "Schedule a daily review?",
        prompt: "Summarize recent changes.",
        hookMessage: "Check the schedule.",
        ...(requestedApprovalLevel ? { requestedApprovalLevel } : {}),
      };
      render(
        <UiTestProviders>
          <TooltipProvider>
            <PendingApprovalCard
              pendingApproval={pendingApproval}
              approvalGuidance=""
              onApprovalGuidanceChange={vi.fn()}
              onSubmitApproval={vi.fn()}
              approveBusy={false}
            />
          </TooltipProvider>
        </UiTestProviders>,
      );
      screen.getByText(pendingApproval.toolName);
      screen.getByText(pendingApproval.prompt);
      screen.getByText(pendingApproval.hookMessage);
      if (requestedApprovalLevel) {
        screen.getByText(
          i18n.t(
            requestedApprovalLevel === "bypass-approval"
              ? "composer.approvalBypass"
              : "composer.approvalDefault",
          ),
        );
      }
    },
  );

  test("exposes an accessible name and disables the guidance textarea while approveBusy is true", () => {
    const { rerender } = render(
      <UiTestProviders>
        <TooltipProvider>
          <PendingApprovalCard
            pendingApproval={sampleApproval}
            approvalGuidance=""
            onApprovalGuidanceChange={vi.fn()}
            onSubmitApproval={vi.fn()}
            approveBusy={false}
            useTranslucency={false}
          />
        </TooltipProvider>
      </UiTestProviders>,
    );

    const expectedLabel = i18n.t("app.approvalGuidancePlaceholder");
    const textarea = screen.getByRole("textbox", { name: expectedLabel }) as HTMLTextAreaElement;
    expect(textarea.disabled).toBe(false);

    rerender(
      <UiTestProviders>
        <TooltipProvider>
          <PendingApprovalCard
            pendingApproval={sampleApproval}
            approvalGuidance="Wait before running"
            onApprovalGuidanceChange={vi.fn()}
            onSubmitApproval={vi.fn()}
            approveBusy={true}
            useTranslucency={false}
          />
        </TooltipProvider>
      </UiTestProviders>,
    );

    expect(
      (screen.getByRole("textbox", { name: expectedLabel }) as HTMLTextAreaElement).disabled,
    ).toBe(true);
  });
});
