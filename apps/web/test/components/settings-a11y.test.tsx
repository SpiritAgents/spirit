/** @vitest-environment jsdom */

import "./setup";

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { HooksSettingsPanel } from "@/components/settings/panels/hooks-settings-panel";
import { McpsSettingsPanel } from "@/components/settings/panels/mcps-settings-panel";
import { RulesSettingsPanel } from "@/components/settings/panels/rules-settings-panel";
import { SkillsSettingsPanel } from "@/components/settings/panels/skills-settings-panel";
import { SettingsSidebarNav } from "@/components/thread-sidebar/settings-sidebar-nav";
import type { DesktopSnapshot } from "@spiritagent/api/types";
import { UiTestProviders } from "./ui-test-providers";

async function flushRovingFocus() {
  await act(async () => {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  });
}

afterEach(() => {
  cleanup();
});

describe("SettingsSidebarNav keyboard roving focus", () => {
  test("exposes a single Tab stop and navigates built-in and extension settings with arrow keys", async () => {
    render(
      <UiTestProviders>
        <SettingsSidebarNav
          narrow={false}
          settingsTab="general"
          extensionSettingsId={null}
          extensionSettingsItems={[
            { id: "ext-alpha", label: "Alpha Extension" },
            { id: "ext-beta", label: "Beta Extension" },
          ]}
          onSettingsTabChange={vi.fn()}
          onExtensionSettingsChange={vi.fn()}
        />
      </UiTestProviders>,
    );

    const nav = screen.getByRole("navigation", { name: "Settings Tabs" });
    const buttons = Array.from(nav.querySelectorAll<HTMLButtonElement>("button"));
    expect(buttons.length).toBeGreaterThanOrEqual(12);

    const tabbableButtons = buttons.filter((button) => button.tabIndex === 0);
    expect(tabbableButtons).toHaveLength(1);
    expect(tabbableButtons[0]?.textContent).toContain("General");

    act(() => {
      tabbableButtons[0]!.focus();
    });
    fireEvent.keyDown(tabbableButtons[0]!, { key: "ArrowDown" });
    await flushRovingFocus();
    expect(document.activeElement?.textContent).toContain("Appearance");

    fireEvent.keyDown(document.activeElement!, { key: "End" });
    await flushRovingFocus();
    expect(document.activeElement?.textContent).toContain("Beta Extension");

    fireEvent.keyDown(document.activeElement!, { key: "Home" });
    await flushRovingFocus();
    expect(document.activeElement?.textContent).toContain("General");
  });
});

describe("Settings list Delete buttons", () => {
  test("use item-qualified accessible names in MCPs, Hooks, Rules, and Skills panels", () => {
    const snapshot = {
      workspaceBinding: "project",
      workspaceRoot: "/workspace",
      mcpServers: [
        {
          name: "docs-server",
          scope: "workspace",
          transportType: "stdio",
          summary: "node docs.js",
        },
        {
          name: "search-api",
          scope: "user",
          transportType: "http",
          summary: "https://example.test",
        },
      ],
      hooksList: [
        { id: "hook-1", scope: "workspace", event: "sessionStart", index: 0, command: "echo hi" },
      ],
      rulesList: [
        {
          id: "rule-1",
          rootKind: "workspace",
          shortLabel: ".spirit/rules/code-style.md",
          enabled: true,
          previewExcerpt: "Use strict types",
        },
      ],
      skillsList: [
        {
          id: "skill-1",
          name: "review-helper",
          rootKind: "user",
          shortLabel: "skills/review-helper/SKILL.md",
          enabled: true,
          description: "Helps review diffs",
        },
      ],
    } as unknown as DesktopSnapshot;

    render(
      <UiTestProviders>
        <McpsSettingsPanel
          snapshot={snapshot}
          mcpsBusy={false}
          onAddMcpServer={vi.fn(async () => {})}
          onDeleteMcpServer={vi.fn(async () => {})}
          onInspectMcpServer={vi.fn(async () => ({}) as never)}
        />
        <HooksSettingsPanel
          snapshot={snapshot}
          hooksBusy={false}
          apiReady
          workspaceBinding="project"
          onSaveHookEntry={vi.fn(async () => {})}
          onDeleteHookEntry={vi.fn(async () => {})}
          onGenerateHookNavigate={vi.fn()}
        />
        <RulesSettingsPanel
          snapshot={snapshot}
          rulesBusy={false}
          apiReady
          onCreateRule={vi.fn(async () => {})}
          onDeleteRule={vi.fn(async () => {})}
          onGenerateRuleNavigate={vi.fn()}
        />
        <SkillsSettingsPanel
          snapshot={snapshot}
          skillsBusy={false}
          apiReady
          onCreateSkill={vi.fn(async () => {})}
          onDeleteSkill={vi.fn(async () => {})}
          onGenerateSkillNavigate={vi.fn()}
        />
      </UiTestProviders>,
    );

    expect(screen.getByRole("button", { name: "Delete docs-server" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Delete search-api" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Delete sessionStart: echo hi" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Delete code-style.md" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Delete Review Helper" })).toBeTruthy();
  });
});
