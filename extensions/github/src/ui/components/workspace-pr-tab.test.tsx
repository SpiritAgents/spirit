/** @vitest-environment jsdom */

import i18next from "i18next";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createPageI18n } from "@spiritagent/extension-sdk";
import { FALLBACK_LANGUAGE } from "@spiritagent/i18n";
import { resources } from "../../locales.js";
import type { GitHubPullRequestDetail } from "../types.js";
import { WorkspacePrTab } from "./workspace-pr-tab.js";

vi.mock("./workspace-pr-detail-view.js", () => ({
  WorkspacePrDetailView: ({ detail }: { detail: GitHubPullRequestDetail }) => (
    <h1>{detail.title}</h1>
  ),
}));

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("a revealed pull request opens in a workspace without a repository", async () => {
  const i18n = await createPageI18n({
    instance: i18next.createInstance(),
    resources,
    locale: "en-US",
    fallbackLocale: FALLBACK_LANGUAGE,
  });
  const unused = vi.fn();
  render(
    <I18nextProvider i18n={i18n}>
      <WorkspacePrTab
        gitSnapshot={{ isRepository: false } as never}
        isActive
        prTabEnabled
        prRevealEnabled
        prRevealNonce={1}
        prRevealRequest={{ owner: "example", repo: "project", number: 7 }}
        onOpenExternal={unused}
        getGitHubAuthStatus={async () => ({ connected: true })}
        getGitHubPullRequestForCurrentBranch={async () => ({
          repository: null,
          branch: "",
          pullRequest: null,
        })}
        listGitHubPullRequests={unused}
        getGitHubPullRequestTabCounts={unused}
        getGitHubPullRequestDetail={async ({ number }) =>
          ({ number, title: "Add a palette", state: "open" }) as GitHubPullRequestDetail
        }
        getGitHubPullRequestConversation={async () => ({ items: [], hasMore: false }) as never}
        getGitHubPullRequestFiles={unused}
        getGitHubPullRequestCommits={unused}
        getGitHubPullRequestChecks={unused}
        mergeGitHubPullRequest={unused}
        markGitHubPullRequestReady={unused}
      />
    </I18nextProvider>,
  );
  expect(await screen.findByRole("heading", { name: "Add a palette" })).toBeTruthy();
  // The list needs the repository of the workspace.
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  expect(await screen.findByText(i18n.t("workspace.prNoRepo"))).toBeTruthy();
});
