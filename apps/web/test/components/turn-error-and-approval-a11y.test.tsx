/** @vitest-environment jsdom */

import "./setup";

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { TurnErrorMessageCard } from "@/components/conversation/turn-error-message-card";
import { PendingApprovalCard } from "@/components/pending-approval-card";
import i18n from "@/lib/i18n";
import { TooltipProvider } from "@spiritagent/ui/tooltip";
import type { PendingToolApprovalSnapshot } from "@spiritagent/api/types";
import { UiTestProviders } from "./ui-test-providers";

afterEach(() => {
  cleanup();
});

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
    expect(alertCard.getAttribute("data-spirit-surface")).toBe("turn-error-card");
    expect(alertCard.textContent).toContain("Request failed");

    rerender(
      <TurnErrorMessageCard content="Request failed" retry={{ attempt: 2, maxAttempts: 4 }} />,
    );

    const statusCard = screen.getByRole("status");
    expect(statusCard.getAttribute("data-spirit-turn-error-retrying")).toBe("true");
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("PendingApprovalCard guidance textarea accessibility and busy state", () => {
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
