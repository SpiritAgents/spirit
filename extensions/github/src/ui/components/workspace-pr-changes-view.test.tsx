/** @vitest-environment jsdom */

import i18next from "i18next";
import { Profiler } from "react";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createPageI18n } from "@spiritagent/extension-sdk";
import { cjkSpacingPlugin, FALLBACK_LANGUAGE } from "@spiritagent/i18n";

import { resources } from "../../locales.js";
import { GitHubLayoutProvider } from "../lib/layout-prefs.js";
import type { GitHubPullRequestChangedFile } from "../types.js";
import { WorkspacePrChangesView } from "./workspace-pr-changes-view.js";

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

test("WorkspacePrChangesView updates sidebar width via DOM during drag without per-frame React commits and toggles file cards", async () => {
  const i18n = await createTestI18n();
  const saveLayout = vi.fn(async () => ({}));
  const files: GitHubPullRequestChangedFile[] = Array.from({ length: 20 }, (_, i) => ({
    filename: `src/file-${i}.ts`,
    status: "modified",
    additions: 3,
    deletions: 1,
    changes: 4,
    patch: `@@ -1,2 +1,3 @@\n-const x = ${i};\n+const x = ${i + 1};`,
  }));

  let commits = 0;
  const rendered = render(
    <I18nextProvider i18n={i18n}>
      <GitHubLayoutProvider initial={{}} save={saveLayout} onError={() => {}}>
        <Profiler
          id="changes-view"
          onRender={() => {
            commits += 1;
          }}
        >
          <WorkspacePrChangesView files={files} />
        </Profiler>
      </GitHubLayoutProvider>
    </I18nextProvider>,
  );

  const separator = rendered.getByRole("separator");
  separator.setPointerCapture = () => {};
  separator.releasePointerCapture = () => {};
  const aside = rendered.container.querySelector("aside");
  expect(aside).toBeTruthy();

  commits = 0;
  act(() => {
    fireEvent.pointerDown(separator, { pointerId: 1, clientX: 208 });
  });
  const commitsAfterDown = commits;

  for (let frame = 1; frame <= 30; frame += 1) {
    act(() => {
      fireEvent.pointerMove(separator, { pointerId: 1, clientX: 208 + frame * 3 });
    });
  }
  // Zero React commits during all 30 pointermove frames while DOM width updates live.
  expect(commits).toBe(commitsAfterDown);
  expect(aside?.style.width).toBe("298px");

  act(() => {
    fireEvent.pointerUp(separator, { pointerId: 1, clientX: 298 });
  });
  expect(saveLayout).toHaveBeenCalledWith({ "pr-files-width": 298 });
  expect(aside?.style.width).toBe("298px");

  // Expanding a single file card toggles only that card.
  const firstHeader = rendered.getAllByRole("button", { expanded: false })[0]!;
  act(() => {
    fireEvent.click(firstHeader);
  });
  expect(firstHeader.getAttribute("aria-expanded")).toBe("true");
  expect(rendered.getAllByRole("button", { expanded: true })).toHaveLength(1);
});
