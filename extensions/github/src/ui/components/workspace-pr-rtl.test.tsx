/** @vitest-environment jsdom */

import i18next from "i18next";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { Direction } from "radix-ui";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createPageI18n } from "@spiritagent/extension-sdk";
import { cjkSpacingPlugin, FALLBACK_LANGUAGE } from "@spiritagent/i18n";
import { resources } from "../../locales.js";
import { GitHubLayoutProvider } from "../lib/layout-prefs.js";
import { GitHubAuthorizationView } from "./github-authorization-view.js";
import { WorkspacePrChangesFileTree } from "./workspace-pr-changes-file-tree.js";
import { WorkspacePrChangesView } from "./workspace-pr-changes-view.js";
import { PrConversationTimeline } from "./workspace-pr-conversation-timeline.js";

class MockResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

function createTestI18n() {
  return createPageI18n({
    instance: i18next.createInstance(),
    resources,
    locale: "en-US",
    fallbackLocale: FALLBACK_LANGUAGE,
    plugins: [cjkSpacingPlugin],
  });
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", MockResizeObserver);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test("GitHubAuthorizationView isolates device userCode as LTR and mirrors ExternalLink in RTL", async () => {
  const i18n = await createTestI18n();
  const rendered = render(
    <I18nextProvider i18n={i18n}>
      <GitHubAuthorizationView
        state={{
          phase: "challenge",
          userCode: "1234-5678",
          verificationUri: "https://example.test/device",
        }}
        close={vi.fn()}
        openExternal={vi.fn(async () => undefined)}
      />
    </I18nextProvider>,
  );

  const code = rendered.getByText("1234-5678");
  expect(code.getAttribute("dir")).toBe("ltr");

  const openButton = rendered.getByRole("button", { name: /Open/i });
  const icon = openButton.querySelector("svg");
  expect(icon?.getAttribute("class")).toContain("rtl:scale-x-[-1]");
});

test("WorkspacePrChangesFileTree uses logical paddingInlineStart and LTR-isolated names", async () => {
  const i18n = await createTestI18n();
  const rendered = render(
    <I18nextProvider i18n={i18n}>
      <WorkspacePrChangesFileTree
        nodes={[
          {
            kind: "dir",
            name: "src",
            path: "src",
            children: [
              {
                kind: "file",
                name: "index.ts",
                path: "src/index.ts",
                file: {
                  filename: "src/index.ts",
                  status: "modified",
                  additions: 1,
                  deletions: 0,
                  changes: 1,
                },
              },
            ],
          },
        ]}
        onSelectFile={vi.fn()}
      />
    </I18nextProvider>,
  );

  const fileButton = rendered.getByRole("button", { name: "index.ts" });
  expect(fileButton.style.paddingInlineStart).toBe("16px");
  expect(fileButton.style.paddingLeft).toBe("");
  expect(fileButton.querySelector("bdi")?.getAttribute("dir")).toBe("ltr");
});

test("PrConversationTimeline anchors vertical rail with insetInlineStart", async () => {
  const i18n = await createTestI18n();
  const rendered = render(
    <I18nextProvider i18n={i18n}>
      <PrConversationTimeline
        items={[
          {
            kind: "commit",
            id: "c1",
            sha: "abc1234",
            subject: "Fix layout",
            authorLogin: "maintainer",
            avatarUrl: "",
            createdAt: "2026-01-01T00:00:00Z",
            url: "https://example.test/commit/abc1234",
          },
        ]}
      />
    </I18nextProvider>,
  );

  const rail = rendered.container.querySelector(".bg-border\\/40") as HTMLElement | null;
  expect(rail).toBeTruthy();
  expect(rail?.style.insetInlineStart).toBe("9.5px");
  expect(rail?.style.left).toBe("");
});

test("WorkspacePrChangesView reverses tree drag-resize delta in RTL", async () => {
  const i18n = await createTestI18n();
  const save = vi.fn(async () => undefined);
  const rendered = render(
    <Direction.DirectionProvider dir="rtl">
      <I18nextProvider i18n={i18n}>
        <GitHubLayoutProvider initial={{ "pr-files-width": 208 }} save={save} onError={vi.fn()}>
          <WorkspacePrChangesView
            files={[
              {
                filename: "src/app.ts",
                status: "modified",
                additions: 2,
                deletions: 1,
                changes: 3,
                patch: "@@ -1,1 +1,2 @@\n-old\n+new\n+more",
              },
            ]}
          />
        </GitHubLayoutProvider>
      </I18nextProvider>
    </Direction.DirectionProvider>,
  );

  const aside = rendered.container.querySelector("aside") as HTMLElement;
  expect(aside.style.width).toBe("208px");

  const separator = rendered.getByRole("separator");
  separator.setPointerCapture = vi.fn();
  separator.releasePointerCapture = vi.fn();

  // In RTL, the file tree sits on the right (inline-start) edge, so dragging left (-40px) widens it.
  fireEvent.pointerDown(separator, { clientX: 500, pointerId: 1 });
  fireEvent.pointerMove(separator, { clientX: 460, pointerId: 1 });
  fireEvent.pointerUp(separator, { clientX: 460, pointerId: 1 });

  expect(aside.style.width).toBe("248px");
  expect(save).toHaveBeenCalledWith({ "pr-files-width": 248 });
});
