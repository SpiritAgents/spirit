/** @vitest-environment jsdom */

import "./setup";

import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { expect, test, vi } from "vitest";

import { PendingQuestionsCard } from "@/components/pending-questions-card";
import type { QuestionDraft } from "@/hooks/useDesktopRuntime";
import type { PendingQuestionsSnapshot } from "@spiritagent/api/types";

const pendingQuestions: PendingQuestionsSnapshot = {
  toolCallId: "questions-1",
  toolName: "ask_questions",
  request: {
    questions: [
      {
        id: "single",
        title: "Single choice",
        allowMultiple: false,
        options: [{ id: "alpha", label: "Alpha" }],
      },
      {
        id: "multi",
        title: "Multiple choice",
        allowMultiple: true,
        options: [
          { id: "beta", label: "Beta" },
          { id: "gamma", label: "Gamma" },
        ],
      },
    ],
  },
};

function Harness({
  onSubmit,
  onSkip,
  snapshot = pendingQuestions,
}: {
  onSubmit: (drafts: Record<string, QuestionDraft>) => void;
  onSkip: () => void;
  snapshot?: PendingQuestionsSnapshot;
}) {
  const [drafts, setDrafts] = useState<Record<string, QuestionDraft>>({});
  return (
    <PendingQuestionsCard
      pendingQuestions={snapshot}
      questionDrafts={drafts}
      questionsBusy={false}
      onUpdateDraft={(questionId, updater) =>
        setDrafts((current) => ({
          ...current,
          [questionId]: updater(current[questionId] ?? { selectedOptionIds: [], customText: "" }),
        }))
      }
      onSubmitQuestions={() => onSubmit(drafts)}
      onSkipQuestions={onSkip}
    />
  );
}

test("accumulates single-choice, multi-choice, and custom drafts across steps before submitting", () => {
  const onSubmit = vi.fn();
  const onSkip = vi.fn();
  render(<Harness onSubmit={onSubmit} onSkip={onSkip} />);

  const skipButton = screen.getByRole("button", { name: "Skip" });

  fireEvent.click(screen.getByRole("button", { name: /Alpha$/ }));
  expect(onSubmit).not.toHaveBeenCalled();
  expect(screen.getByText("Multiple choice")).toBeTruthy();

  const multiCustomAnswer = screen.getByPlaceholderText("Add details or an unlisted option");
  fireEvent.change(multiCustomAnswer, { target: { value: "Preset and custom" } });
  fireEvent.keyDown(multiCustomAnswer, { key: "Enter" });
  expect(onSubmit).not.toHaveBeenCalled();
  expect(screen.getByText("Multiple choice")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: /Beta$/ }));
  fireEvent.click(screen.getByRole("button", { name: /Gamma$/ }));
  expect(onSubmit).not.toHaveBeenCalled();

  const doneButton = screen.getByRole("button", { name: "Done" });
  fireEvent.click(doneButton);
  expect(onSubmit).toHaveBeenCalledWith({
    single: { selectedOptionIds: ["alpha"], customText: "" },
    multi: { selectedOptionIds: ["beta", "gamma"], customText: "Preset and custom" },
  });

  fireEvent.click(skipButton);
  expect(onSkip).toHaveBeenCalledTimes(1);
});

test("submits a single-choice custom answer with Enter but not during IME composition", () => {
  const onSubmit = vi.fn();
  render(
    <Harness
      onSubmit={onSubmit}
      onSkip={() => {}}
      snapshot={{
        ...pendingQuestions,
        request: { questions: [pendingQuestions.request.questions[0]!] },
      }}
    />,
  );

  const customAnswer = screen.getByPlaceholderText("Add details or an unlisted option");
  fireEvent.change(customAnswer, { target: { value: "Custom only" } });
  fireEvent.keyDown(customAnswer, { key: "Enter", isComposing: true });
  expect(onSubmit).not.toHaveBeenCalled();

  fireEvent.keyDown(customAnswer, { key: "Enter" });
  expect(onSubmit).toHaveBeenCalledWith({
    single: { selectedOptionIds: [], customText: "Custom only" },
  });
});

test("displays step progress between navigation buttons for multi-question flows, exposes aria-pressed, and supports Mod+Enter in multi-select custom input", () => {
  const onSubmit = vi.fn();
  render(
    <Harness
      onSubmit={onSubmit}
      onSkip={() => {}}
      snapshot={{ ...pendingQuestions, toolCallId: "questions-step-a11y" }}
    />,
  );

  const counter = screen.getByText("1 / 2");
  const prevBtn = screen.getByRole("button", { name: "Previous question" });
  const nextBtn = screen.getByRole("button", { name: "Next question" });
  expect(prevBtn.compareDocumentPosition(counter) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(counter.compareDocumentPosition(nextBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

  const alphaBtn = screen.getByRole("button", { name: /Alpha$/ });
  expect(alphaBtn.getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(alphaBtn);

  expect(screen.getByText("2 / 2")).toBeTruthy();
  const betaBtn = screen.getByRole("button", { name: /Beta$/ });
  const gammaBtn = screen.getByRole("button", { name: /Gamma$/ });
  expect(betaBtn.getAttribute("aria-pressed")).toBe("false");
  expect(gammaBtn.getAttribute("aria-pressed")).toBe("false");
  expect(betaBtn.querySelector("svg")).toBeNull();

  fireEvent.click(betaBtn);
  expect(betaBtn.getAttribute("aria-pressed")).toBe("true");
  expect(betaBtn.querySelector("svg")).toBeNull();
  expect(gammaBtn.getAttribute("aria-pressed")).toBe("false");

  const customInput = screen.getByLabelText("Add details or an unlisted option");
  fireEvent.change(customInput, { target: { value: "Extra detail" } });
  fireEvent.keyDown(customInput, { key: "Enter", metaKey: true });
  expect(onSubmit).toHaveBeenCalledWith({
    single: { selectedOptionIds: ["alpha"], customText: "" },
    multi: { selectedOptionIds: ["beta"], customText: "Extra detail" },
  });
});

test("arrows focus choices without advancing or overriding text input and multiple selection", () => {
  const snapshot = {
    ...pendingQuestions,
    toolCallId: "keyboard",
    request: {
      questions: [
        {
          ...pendingQuestions.request.questions[0]!,
          options: [
            { id: "one", label: "One" },
            { id: "two", label: "Two" },
          ],
        },
        pendingQuestions.request.questions[1]!,
      ],
    },
  };
  render(<Harness snapshot={snapshot} onSubmit={vi.fn()} onSkip={vi.fn()} />);
  const one = screen.getByRole("button", { name: /One$/ });
  const two = screen.getByRole("button", { name: /Two$/ });
  expect(document.activeElement).toBe(document.body);
  fireEvent.keyDown(document.body, { key: "ArrowDown" });
  expect(document.activeElement).toBe(one);
  fireEvent.keyDown(one, { key: "ArrowUp" });
  expect(document.activeElement).toBe(two);
  expect(two.getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(two);
  const input = screen.getByRole("textbox");
  input.focus();
  fireEvent.keyDown(input, { key: "ArrowDown" });
  expect(document.activeElement).toBe(input);
  const beta = screen.getByRole("button", { name: /Beta$/ });
  beta.focus();
  fireEvent.keyDown(beta, { key: "ArrowDown" });
  const gamma = screen.getByRole("button", { name: /Gamma$/ });
  expect(document.activeElement).toBe(gamma);
  expect(gamma.getAttribute("aria-pressed")).toBe("false");
});

test("closed choices submit the selected ID without offering unsupported free text", () => {
  const onSubmit = vi.fn();
  const snapshot = {
    ...pendingQuestions,
    request: { questions: [{ ...pendingQuestions.request.questions[0]!, allowCustomText: false }] },
  };
  render(<Harness snapshot={snapshot} onSubmit={onSubmit} onSkip={vi.fn()} />);
  expect(screen.queryByRole("textbox")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /Alpha$/ }));
  fireEvent.click(screen.getByRole("button", { name: "Done" }));
  expect(onSubmit).toHaveBeenCalledWith({
    single: { selectedOptionIds: ["alpha"], customText: "" },
  });
});
