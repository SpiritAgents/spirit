/** @vitest-environment jsdom */

import "./setup";

import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { WorkspaceFilePickerDialog } from "@/components/workspace-file-picker-dialog";
import i18n from "@/lib/i18n";

type PickerProps = Parameters<typeof WorkspaceFilePickerDialog>[0];

function picker(overrides: Partial<PickerProps> = {}) {
  return (
    <WorkspaceFilePickerDialog
      open
      onOpenChange={vi.fn()}
      workspaceRoot="/workspace"
      workspaceBinding="project"
      indexReady
      searchWorkspaceFiles={() => []}
      recentFiles={[]}
      onOpenWorkspaceFile={vi.fn()}
      onOpenExternalFile={vi.fn()}
      statHostTextFile={async () => ({ exists: false, isFile: false })}
      {...overrides}
    />
  );
}

function search(value: string) {
  fireEvent.change(screen.getByRole("combobox"), { target: { value } });
}

test("only project workspaces wait for indexing before reporting an empty search", async () => {
  const { rerender } = render(picker({ indexReady: false }));
  screen.getByText(i18n.t("workspace.filePickerIndexing"));

  rerender(picker({ workspaceBinding: "none", workspaceRoot: "", indexReady: false }));
  screen.getByText(i18n.t("workspace.filePickerEmpty"));
  search("/does/not/exist.txt");
  await screen.findByText(i18n.t("workspace.filePickerAbsolutePathNotFound"));
});

test("a late missing-file result cannot hide a re-entered path", async () => {
  const first = Promise.withResolvers<{ exists: boolean; isFile: boolean }>();
  const second = Promise.withResolvers<{ exists: boolean; isFile: boolean }>();
  const statHostTextFile = vi
    .fn<PickerProps["statHostTextFile"]>()
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise);
  const onOpenExternalFile = vi.fn();
  render(
    picker({ workspaceBinding: "none", workspaceRoot: "", statHostTextFile, onOpenExternalFile }),
  );

  const path = "/notes/report.txt";
  search(path);
  search("");
  await act(async () => first.resolve({ exists: false, isFile: false }));
  search(path);
  expect(statHostTextFile).toHaveBeenCalledTimes(2);
  screen.getByRole("option", { name: /report\.txt/ });

  await act(async () => second.resolve({ exists: true, isFile: true }));
  fireEvent.click(screen.getByRole("option", { name: /report\.txt/ }));
  expect(onOpenExternalFile).toHaveBeenCalledWith(path);
});

test("reopening clears an in-flight query and validates recents once per open", async () => {
  const stat = Promise.withResolvers<{ exists: boolean; isFile: boolean }>();
  const statHostTextFile = vi.fn(() => stat.promise);
  const first = vi.fn();
  const next = vi.fn();
  const { rerender } = render(picker({ statHostTextFile, onValidateRecentFiles: first }));
  search("/notes/report.txt");
  expect(statHostTextFile).toHaveBeenCalledOnce();
  rerender(picker({ statHostTextFile, onValidateRecentFiles: next }));
  expect(first).toHaveBeenCalledOnce();
  expect(next).not.toHaveBeenCalled();

  rerender(picker({ open: false, statHostTextFile, onValidateRecentFiles: next }));
  await act(async () => stat.resolve({ exists: false, isFile: false }));
  rerender(picker({ statHostTextFile, onValidateRecentFiles: next }));
  expect(next).toHaveBeenCalledOnce();
  expect((screen.getByRole("combobox") as HTMLInputElement).value).toBe("");
});
