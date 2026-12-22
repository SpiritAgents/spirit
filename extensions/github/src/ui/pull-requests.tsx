import i18next from "i18next";
import { createElement, useCallback, useEffect, useMemo, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { DirectionProvider } from "@spiritagent/ui/direction";
import { GitPullRequest, GitPullRequestClosed, GitPullRequestDraft } from "lucide-react";
import { cjkSpacingPlugin, FALLBACK_LANGUAGE } from "@spiritagent/i18n";
import { WorkspaceMarkdownLinkProvider } from "@spiritagent/ui/rendering";
import type { PullRequestChipStatus } from "@spiritagent/ui/composer";
import {
  createPageI18n,
  getSpiritTabBridge,
  resolvePageDirection,
  subscribePageContext,
  type SpiritDesktopTabPageContext,
} from "@spiritagent/extension-sdk";
import { resources } from "../locales.js";
import type { GitHubPullRequestUrlRef } from "../pull-request-url.js";
import { WorkspacePrTab } from "./components/workspace-pr-tab.js";
import { createGitHubRpcClient } from "./lib/github-rpc-client.js";
import { GitHubLayoutProvider } from "./lib/layout-prefs.js";
import { GitHubPageProvider } from "./page-context.js";
import "./style.css";

function statusIcon(status?: PullRequestChipStatus) {
  const Icon =
    status === "draft"
      ? GitPullRequestDraft
      : status === "closed"
        ? GitPullRequestClosed
        : GitPullRequest;
  const svg = renderToStaticMarkup(
    createElement(Icon, { strokeWidth: 1.75, stroke: "black", width: 24, height: 24 }),
  );
  return {
    type: "image" as const,
    monochrome: true,
    dataUrl: `data:image/svg+xml;base64,${btoa(svg)}`,
  };
}

async function start() {
  const { tab: page } = getSpiritTabBridge();
  const initial = await page.ready();
  const initialLayout = (await page.request("getLayout")) as Record<string, unknown>;
  const i18n = await createPageI18n({
    instance: i18next.createInstance(),
    resources,
    locale: initial.locale,
    dir: initial.dir,
    fallbackLocale: FALLBACK_LANGUAGE,
    plugins: [cjkSpacingPlugin],
  });
  const api = createGitHubRpcClient(page);
  function App() {
    const [context, setContext] = useState<SpiritDesktopTabPageContext>(initial);
    const [error, setError] = useState<string>();
    const target = context.initialParams as GitHubPullRequestUrlRef | undefined;
    const owner = target?.owner,
      repo = target?.repo,
      number = target?.number;
    const reveal = useMemo(
      () => (owner && repo && number ? { owner, repo, number } : undefined),
      [owner, repo, number],
    );
    const reportError = useCallback(
      (error: unknown) => setError(error instanceof Error ? error.message : String(error)),
      [],
    );
    const saveLayout = useCallback(
      (patch: Record<string, number>) => page.request("setLayout", patch),
      [],
    );
    const external = useCallback(
      (url: string) => {
        void page.openExternal(url).catch(reportError);
      },
      [reportError],
    );
    const openLink = useCallback(
      (url: string) => {
        void page
          .request("openLink", { url })
          .then((handled) => {
            if (!handled) external(url);
          })
          .catch(reportError);
      },
      [external, reportError],
    );
    useEffect(() => subscribePageContext(page, i18n, setContext, { flush: flushSync }), []);
    useEffect(() => page.mounted(), []);
    useEffect(() => {
      const handleLink = (event: MouseEvent) => {
        if (event.defaultPrevented || !(event.target instanceof Element)) return;
        const link = event.target.closest<HTMLAnchorElement>("a[href]");
        if (!link || link.getAttribute("href")?.startsWith("#")) return;
        event.preventDefault();
        openLink(link.href);
      };
      document.addEventListener("click", handleLink);
      return () => document.removeEventListener("click", handleLink);
    }, [openLink]);
    const dir = resolvePageDirection(context.locale, context.dir);
    return (
      <DirectionProvider dir={dir}>
        <I18nextProvider i18n={i18n}>
          <GitHubPageProvider context={context}>
            <GitHubLayoutProvider initial={initialLayout} save={saveLayout} onError={reportError}>
              <WorkspaceMarkdownLinkProvider
                onLinkClick={(url, event) => {
                  event.preventDefault();
                  openLink(url);
                  return true;
                }}
              >
                <div
                  data-workspace-tools-split
                  className="relative flex h-full min-h-0 flex-col overflow-hidden"
                >
                  {error ? (
                    <p role="alert" className="px-3 pt-2 text-xs text-destructive">
                      {error}
                    </p>
                  ) : null}
                  <WorkspacePrTab
                    key={`${context.workspaceRoot}:${context.authorizationConfigured}`}
                    {...api}
                    gitSnapshot={context.workspace}
                    isActive={context.visible}
                    prTabEnabled
                    onAuthorize={() => {
                      void page.openExtensionDetails().catch(reportError);
                    }}
                    onOpenExternal={external}
                    prRevealEnabled={Boolean(reveal)}
                    prRevealNonce={reveal ? (context.navigationRevision ?? 0) + 1 : 0}
                    prRevealRequest={reveal}
                    onPrDiffAddToThread={(attachment) => {
                      void page.addAttachment({ kind: "prDiff", ...attachment }).catch(reportError);
                    }}
                    onTitleChange={(title) =>
                      page.setChrome({ title: title ?? i18n.t("workspace.prTab") })
                    }
                    onPrStatusChange={(status) => page.setChrome({ icon: statusIcon(status) })}
                    className="min-h-0 flex-1"
                  />
                </div>
              </WorkspaceMarkdownLinkProvider>
            </GitHubLayoutProvider>
          </GitHubPageProvider>
        </I18nextProvider>
      </DirectionProvider>
    );
  }
  createRoot(document.getElementById("root")!, {
    onUncaughtError: (error) => page.fail(error),
  }).render(<App />);
}
void start();
