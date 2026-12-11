/** @vitest-environment jsdom */

import "./setup";

import { act, fireEvent, render, screen } from "@testing-library/react";
import { File, ListTodo } from "lucide-react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { resources } from "@spiritagent/i18n/all-resources";
import { buildComposerLabels } from "@spiritagent/ui/composer";
import { resolveWorkspaceFilesTabIcon } from "@spiritagent/ui/rendering/workspace-explorer-icon";

import { SkillsSettingsPanel } from "@/components/settings/panels/skills-settings-panel";
import { WorkspaceFilePickerDialog } from "@/components/workspace-file-picker-dialog";
import { buildAtReferenceMenuItems } from "@/lib/composer-at-reference-demo";
import i18n, { changeLanguage, ensureLocaleLoaded } from "@/lib/i18n";

const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;

beforeEach(() => {
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(async () => {
  vi.unstubAllGlobals();
  HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
  await act(async () => {
    await changeLanguage("en-US");
  });
});

test("all supported UI locales define the localized UI strings", () => {
  for (const [locale, bundle] of Object.entries(resources)) {
    const t = bundle.translation;
    expect(t.settings.skills.trim().length, `${locale} settings.skills`).toBeGreaterThan(0);
    expect(t.common.beta.trim().length, `${locale} common.beta`).toBeGreaterThan(0);
    expect(t.workspace.plan.trim().length, `${locale} workspace.plan`).toBeGreaterThan(0);
    expect(t.tool.shellOutput.trim().length, `${locale} tool.shellOutput`).toBeGreaterThan(0);
    expect(
      t.app.resizeSplitIntersection.trim().length,
      `${locale} app.resizeSplitIntersection`,
    ).toBeGreaterThan(0);
  }
});

test("resolveWorkspaceFilesTabIcon uses explicit isPlan flag instead of English title matching", () => {
  expect(resolveWorkspaceFilesTabIcon("計画", { isPlan: true })).toBe(ListTodo);
  expect(resolveWorkspaceFilesTabIcon("План", { isPlan: true })).toBe(ListTodo);
  expect(resolveWorkspaceFilesTabIcon("Plan")).toBe(File);
  expect(resolveWorkspaceFilesTabIcon(undefined)).toBeUndefined();
});

test("buildComposerLabels resolves workspacePlanChip from workspace.plan", async () => {
  await Promise.all([ensureLocaleLoaded("ja"), ensureLocaleLoaded("zh-Hant-TW")]);
  const jaLabels = buildComposerLabels((key) => i18n.getFixedT("ja")(key));
  expect(jaLabels.workspacePlanChip).toBe("計画");

  const twLabels = buildComposerLabels((key) => i18n.getFixedT("zh-Hant-TW")(key));
  expect(twLabels.workspacePlanChip).toBe("計劃");
  expect(twLabels.planChip).toBe("規劃");
});

test("SkillsSettingsPanel heading follows the active locale", async () => {
  render(
    <SkillsSettingsPanel
      snapshot={null}
      skillsBusy={false}
      apiReady={true}
      onCreateSkill={vi.fn(async () => {})}
      onDeleteSkill={vi.fn(async () => {})}
    />,
  );

  expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Skills");

  await act(async () => {
    await changeLanguage("zh-Hans-CN");
  });
  expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
    i18n.getFixedT("zh-Hans-CN")("settings.skills"),
  );
  expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("技能");

  await act(async () => {
    await changeLanguage("ja");
  });
  expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("スキル");
});

test("WorkspaceFilePickerDialog localizes Plan label and filters by localized query", async () => {
  await act(async () => {
    await changeLanguage("ja");
  });

  render(
    <WorkspaceFilePickerDialog
      open={true}
      onOpenChange={vi.fn()}
      workspaceRoot="/workspace"
      workspaceBinding="project"
      indexReady={true}
      searchWorkspaceFiles={vi.fn(() => [])}
      onOpenWorkspaceFile={vi.fn()}
      onOpenExternalFile={vi.fn()}
      statHostTextFile={vi.fn(async () => ({ exists: false, isFile: false }))}
      onOpenPlan={vi.fn()}
      recentFiles={[]}
    />,
  );

  expect(screen.getByText("計画")).not.toBeNull();
  expect(screen.queryByText("Plan")).toBeNull();

  const input = screen.getByRole("combobox");
  fireEvent.change(input, { target: { value: "計画" } });
  expect(screen.getByText("計画")).not.toBeNull();

  await act(async () => {
    await changeLanguage("ru");
  });
  fireEvent.change(input, { target: { value: "план" } });
  expect(screen.getByText("План")).not.toBeNull();
});

test("buildAtReferenceMenuItems matches both localized Plan label and English plan query", () => {
  const planPath = "/workspace/.spirit/plan.md";
  const byLocalized = buildAtReferenceMenuItems({
    view: "root",
    rawQuery: "計画",
    fileSuggestions: [],
    sessions: [],
    planPath,
    planLabel: "計画",
  });
  expect(byLocalized).toEqual([{ kind: "plan", path: planPath }]);

  const byEnglish = buildAtReferenceMenuItems({
    view: "root",
    rawQuery: "pla",
    fileSuggestions: [],
    sessions: [],
    planPath,
    planLabel: "計画",
  });
  expect(byEnglish).toEqual([{ kind: "plan", path: planPath }]);

  const noDuplicate = buildAtReferenceMenuItems({
    view: "root",
    rawQuery: "plan",
    fileSuggestions: [planPath],
    sessions: [],
    planPath,
    planLabel: "計画",
  });
  expect(noDuplicate).toEqual([{ kind: "plan", path: planPath }]);
});
