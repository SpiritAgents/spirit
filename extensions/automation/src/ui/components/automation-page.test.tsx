/** @vitest-environment jsdom */

import "../../test-fixtures/setup.js";

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { expect, test, vi } from "vitest";
import type {
  SpiritDesktopSidebarPageApi,
  SpiritDesktopSidebarPageContext,
} from "@spiritagent/extension-sdk";
import { resources as shared } from "@spiritagent/i18n/all-resources";
import { resources } from "../../locales.js";
import type { AutomationDetail, AutomationPageSnapshot } from "../../page-contract.js";
import { makeEditor } from "../../test-fixtures/ui-test-providers.js";
import { createAutomationI18n } from "../lib/i18n.js";
import { AutomationPage } from "./automation-page.js";

const modelRef = { providerId: "studio", name: "model-alpha" };
const detail: AutomationDetail = {
  definition: {
    id: "nightly",
    title: "Nightly check",
    overview: "Check the latest changes.",
    trigger: { kind: "time", schedule: { kind: "hourly" } },
    workspaceRoot: "/workspace/demo",
    modelRef,
    approvalLevel: "default",
    enabled: true,
    createdAtUnixMs: 1,
    updatedAtUnixMs: 1,
  },
  runs: [
    {
      id: "run-1",
      automationId: "nightly",
      sessionId: "session-1",
      startedAtUnixMs: 10,
      status: "completed",
    },
  ],
};
const snapshot: AutomationPageSnapshot = {
  automationsList: [{ ...detail.definition, scheduleLabel: "Hourly" }],
  triggers: [],
};

async function openPage(request: SpiritDesktopSidebarPageApi["request"]) {
  const { models, workspaces } = makeEditor(modelRef, [
    { ref: modelRef, name: modelRef.name, providerId: modelRef.providerId, effort: "high" },
  ]);
  const initial: SpiritDesktopSidebarPageContext = {
    extensionId: "built-in/automation",
    contributionId: "automations",
    channelId: "channel",
    instanceId: "page",
    visible: true,
    locale: "en-US",
    theme: { htmlClassName: "", htmlStyle: "", cssText: "" },
    route: "",
    models,
    session: { approvalLevel: "bypass-approval" },
    workspaces: { ...workspaces, workspaceBinding: "none" },
  };
  let changeContext: Parameters<SpiritDesktopSidebarPageApi["onContextChange"]>[0];
  let sendEvent: Parameters<SpiritDesktopSidebarPageApi["onEvent"]>[0];
  const unsubscribe = vi.fn();
  const page = {
    ready: async () => initial,
    mounted: vi.fn(),
    fail: vi.fn(),
    onContextChange(listener) {
      changeContext = listener;
      return vi.fn();
    },
    onEvent(listener) {
      sendEvent = listener;
      return unsubscribe;
    },
    request,
    navigate: vi.fn(async () => {}),
    setModal: vi.fn(),
    openSession: vi.fn(async () => {}),
    newThread: vi.fn(async () => {}),
    forgetRoute: vi.fn(async () => {}),
    openExtensionDetails: vi.fn(async () => {}),
    openExternal: vi.fn(async () => {}),
    addAttachment: vi.fn(async () => {}),
    addWorkspace: vi.fn(async () => {}),
  } satisfies SpiritDesktopSidebarPageApi;
  const i18n = await createAutomationI18n(initial.locale);
  const { unmount } = render(
    <I18nextProvider i18n={i18n}>
      <AutomationPage page={page} initial={initial} />
    </I18nextProvider>,
  );

  return {
    page,
    unmount,
    unsubscribe,
    change: () => act(() => sendEvent({ event: "change" })),
    context: (patch: Partial<SpiritDesktopSidebarPageContext>) =>
      act(() => changeContext({ ...initial, ...patch })),
  };
}

test("newer page events win over slow snapshots and host routes open the matching run", async () => {
  const first = Promise.withResolvers<AutomationPageSnapshot>();
  const request = vi
    .fn<SpiritDesktopSidebarPageApi["request"]>()
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce(snapshot)
    .mockResolvedValueOnce(detail)
    .mockResolvedValueOnce({ automationsList: [], triggers: [] })
    .mockResolvedValueOnce(undefined);
  const { page, change, context, unmount, unsubscribe } = await openPage(request);
  change();
  const item = await screen.findByRole("button", { name: /Nightly check/ });
  await act(async () => first.resolve({ automationsList: [], triggers: [] }));
  fireEvent.click(item);
  expect(page.navigate).toHaveBeenCalledWith("nightly");
  context({ route: "nightly" });
  fireEvent.keyDown(await screen.findByRole("row", { name: /Completed/ }), { key: "Enter" });
  expect(page.openSession).toHaveBeenCalledWith("session-1");

  change();
  await waitFor(() => expect(page.forgetRoute).toHaveBeenCalledWith("nightly"));
  unmount();
  expect(unsubscribe).toHaveBeenCalledOnce();
});

test("a language change updates the native controls in a live draft without losing input", async () => {
  const request = vi.fn<SpiritDesktopSidebarPageApi["request"]>(async (method) =>
    method === "snapshot" ? snapshot : undefined,
  );
  const { page, context } = await openPage(request);
  fireEvent.click(await screen.findByRole("button", { name: "Create Automation" }));
  expect(page.setModal).toHaveBeenLastCalledWith(true);
  fireEvent.change(screen.getByLabelText("Automation title"), {
    target: { value: "  Daily review  " },
  });

  context({ locale: "ar", dir: "rtl" });
  const labels = resources.ar.translation.automations;
  const overview = await screen.findByLabelText(labels.dialogOverviewPlaceholder);
  expect(document.documentElement.dir).toBe("rtl");
  screen.getByRole("button", { name: shared.ar.translation.app.selectModel });
  fireEvent.change(overview, { target: { value: "Check the report." } });
  fireEvent.click(screen.getByRole("button", { name: shared.ar.translation.common.create }));

  await waitFor(() => expect(page.setModal).toHaveBeenLastCalledWith(false));
  expect(request).toHaveBeenCalledWith("create", {
    title: "Daily review",
    overview: "Check the report.",
    trigger: { kind: "time", schedule: { kind: "daily", hour: 20, minute: 0 } },
    modelRef,
    effort: "high",
    approvalLevel: "bypass-approval",
    workspaceRoot: "/home/demo",
  });
  fireEvent.click(screen.getByRole("button", { name: labels.generate }));
  await waitFor(() => expect(page.newThread).toHaveBeenCalledWith(labels.generateComposerSeed));
});

test("a failed snapshot can be retried without remounting the page", async () => {
  const request = vi
    .fn<SpiritDesktopSidebarPageApi["request"]>()
    .mockRejectedValueOnce(new Error("Temporarily unavailable"))
    .mockResolvedValueOnce(snapshot);
  await openPage(request);
  expect((await screen.findByRole("alert")).textContent).toContain("Temporarily unavailable");
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await screen.findByRole("button", { name: /Nightly check/ });
  expect(screen.queryByRole("alert")).toBeNull();
});
