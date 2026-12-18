import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useTranslation } from "react-i18next";
import {
  resolvePageDirection,
  subscribePageContext,
  type SpiritDesktopSidebarPageApi,
  type SpiritDesktopSidebarPageContext,
} from "@spiritagent/extension-sdk";
import { Button } from "@spiritagent/ui/button";
import type { AutomationPageMethods, AutomationPageSnapshot } from "../../page-contract.js";
import { AutomationProviders } from "./automation-providers.js";
import { AutomationDetailView } from "./automation-detail-view.js";
import { AutomationsView } from "./automations-view.js";
import { CreateAutomationDialog } from "./create-automation-dialog.js";
import type { AutomationEditor } from "./automation-form.js";

type PageProps = {
  page: SpiritDesktopSidebarPageApi;
  initial: SpiritDesktopSidebarPageContext;
};

export function AutomationPage({ page, initial }: PageProps) {
  const { t, i18n } = useTranslation();
  const [context, setContext] = useState(initial);
  const [snapshot, setSnapshot] = useState<AutomationPageSnapshot>();
  const [error, setError] = useState<string>();
  const revision = useRef(0);
  const request = useCallback(
    async <K extends keyof AutomationPageMethods>(
      method: K,
      params: AutomationPageMethods[K]["params"],
    ) => page.request(method, params) as Promise<AutomationPageMethods[K]["result"]>,
    [page],
  );
  const refresh = useCallback(() => {
    const current = ++revision.current;
    return request("snapshot", undefined).then(
      (next) => {
        if (current !== revision.current) return;
        setSnapshot(next);
        setError(undefined);
      },
      (reason: unknown) => {
        if (current === revision.current) {
          setError(reason instanceof Error ? reason.message : String(reason));
        }
      },
    );
  }, [request]);

  useEffect(() => subscribePageContext(page, i18n, setContext, { flush: flushSync }), [page, i18n]);
  useEffect(() => {
    const unsubscribe = page.onEvent(({ event }) => {
      if (event === "change") void refresh();
    });
    void refresh();
    page.mounted();
    return () => {
      unsubscribe();
      revision.current++;
    };
  }, [page, refresh]);

  const reportError = useCallback((reason: unknown) => {
    setError(reason instanceof Error ? reason.message : String(reason));
  }, []);
  const getAutomation = useCallback(
    async (id: string) => {
      const detail = await request("get", { id });
      if (!detail) await page.forgetRoute(id);
      return detail;
    },
    [page, request],
  );

  const { models, workspaces, session, route } = context;
  const editor: AutomationEditor | undefined =
    models && workspaces && session && snapshot
      ? {
          models,
          workspaces,
          session,
          onAddWorkspace: workspaces.canAdd
            ? () => void page.addWorkspace().catch(reportError)
            : undefined,
          triggerRuntime: {
            contributions: snapshot.triggers,
            resolveMenu: (params) => request("resolveMenu", params),
            cancelMenu: (params) => request("cancelMenu", params),
            validate: (params) => request("validate", params),
            openExtensionDetails: (id) => void page.openExtensionDetails(id).catch(reportError),
          },
        }
      : undefined;

  return (
    <AutomationProviders dir={resolvePageDirection(context.locale, context.dir)}>
      <div
        className="flex min-h-0 flex-1 flex-col overflow-hidden"
        data-spirit-content-translucency={context.theme.useTranslucency}
      >
        {error ? (
          <div
            role="alert"
            className="flex items-center justify-center gap-3 p-4 text-sm text-destructive"
          >
            <span data-spirit-selectable="text">{error}</span>
            <Button type="button" size="sm" variant="outline" onClick={() => void refresh()}>
              {t("common.retry")}
            </Button>
          </div>
        ) : null}
        {editor && snapshot ? (
          route ? (
            <AutomationDetailView
              automationId={route}
              items={snapshot.automationsList}
              editor={editor}
              onBack={() => void page.navigate("").catch(reportError)}
              onOpenSession={(id) => void page.openSession(id).catch(reportError)}
              getAutomation={getAutomation}
              updateAutomation={async (id, patch) => {
                await request("update", { id, patch });
                await refresh();
              }}
            />
          ) : (
            <AutomationList
              page={page}
              editor={editor}
              snapshot={snapshot}
              reportError={reportError}
              onCreate={async (input) => {
                await request("create", input);
                await refresh();
              }}
              onDelete={async (id) => {
                await request("delete", { id });
                await page.forgetRoute(id).catch(reportError);
                await refresh();
              }}
            />
          )
        ) : error ? null : (
          <p role="status" className="p-8 text-sm text-muted-foreground">
            {t("common.loading")}
          </p>
        )}
      </div>
    </AutomationProviders>
  );
}

function AutomationList({
  page,
  editor,
  snapshot,
  onCreate,
  onDelete,
  reportError,
}: {
  page: SpiritDesktopSidebarPageApi;
  editor: AutomationEditor;
  snapshot: AutomationPageSnapshot;
  onCreate(input: AutomationPageMethods["create"]["params"]): Promise<void>;
  onDelete(id: string): Promise<void>;
  reportError(reason: unknown): void;
}) {
  const { t } = useTranslation();
  const [creating, setCreating] = useState(false);
  const [generating, setGenerating] = useState(false);
  const setModal = useCallback((open: boolean) => page.setModal(open), [page]);
  useLayoutEffect(() => {
    if (!creating) return;
    setModal(true);
    return () => setModal(false);
  }, [creating, setModal]);

  return (
    <>
      <AutomationsView
        items={snapshot.automationsList}
        generating={generating}
        onModalChange={setModal}
        onCreateAutomation={() => setCreating(true)}
        onGenerateAutomation={() => {
          setGenerating(true);
          void page
            .newThread(t("automations.generateComposerSeed"))
            .catch(reportError)
            .finally(() => setGenerating(false));
        }}
        onOpenAutomation={(id) => void page.navigate(id).catch(reportError)}
        onDeleteAutomation={onDelete}
      />
      <CreateAutomationDialog
        open={creating}
        onOpenChange={setCreating}
        editor={editor}
        onSubmit={onCreate}
      />
    </>
  );
}
