import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";

import type {
  DesktopExtensionSearchGroup,
  DesktopExtensionSearchQueryRequest,
  DesktopExtensionSearchResult,
} from "@spiritagent/api/types";
import {
  ExtensionSearchSession,
  matchDeclaredItems,
  type ExtensionSearchRequest,
  type ExtensionSearchSource,
} from "@/lib/extension-search";
import type { PickerSection } from "@/lib/picker-entries";

const QUERY_DELAY_MS = 150;

/** Queries the extensions that contribute to `source`, or to All without one. */
export function usePickerExtensions({
  extensions,
  source,
  path,
  query: typed,
  workspaceRoot,
  onQuery,
}: {
  extensions: readonly ExtensionSearchSource[];
  source: string | null;
  /** Ids of the open submenus. */
  path: string[];
  query: string;
  workspaceRoot: string;
  onQuery(
    request: DesktopExtensionSearchQueryRequest,
  ): Promise<DesktopExtensionSearchResult | null>;
}) {
  const { t, i18n } = useTranslation();
  const [session] = useState(() => new ExtensionSearchSession(onQuery));
  const [revision, setRevision] = useState(0);
  const results = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const inMenu = path.length > 0;
  const query = typed.trim();

  const lists = useMemo(
    () =>
      extensions
        .filter(
          ({ id, search }) => id === source || (!inMenu && (!source || search.tab === source)),
        )
        .map((contributor) => {
          const { extension, search, authorized } = contributor;
          const request: ExtensionSearchRequest = {
            extensionId: extension.id,
            contributionId: search.id,
            scope: source ? "tab" : "all",
            path,
            query,
            workspaceRoot,
            locale: i18n.language,
          };
          return {
            contributor,
            request,
            dynamic: authorized && (inMenu || !search.items),
          };
        }),
    [extensions, source, inMenu, path, query, workspaceRoot, i18n.language],
  );
  const requests = lists.filter(({ dynamic }) => dynamic).map(({ request }) => request);

  // Requests are plain data. Comparing them as text keeps a render from restarting the delay.
  const pending = JSON.stringify({ requests, revision });
  const delay = query ? QUERY_DELAY_MS : 0;
  useEffect(() => {
    const load = () => {
      const { requests } = JSON.parse(pending) as { requests: ExtensionSearchRequest[] };
      for (const request of requests) session.load(request);
    };
    if (!delay) return load();
    const timer = setTimeout(load, delay);
    return () => clearTimeout(timer);
  }, [session, pending, delay]);

  const sections = useMemo(
    () =>
      lists.flatMap(({ contributor, request, dynamic }): PickerSection[] => {
        const { id, extension, search, authorized } = contributor;
        const owned = id === source;
        if (!authorized) {
          const label = t("settings.connectNamedProviderTitle", {
            provider: extension.displayName,
          });
          return owned
            ? [{ entries: [{ kind: "authorization", value: id, label, contributor }] }]
            : [];
        }
        const groups: DesktopExtensionSearchGroup[] = dynamic
          ? (results.get(request).result?.groups ?? [])
          : [{ items: matchDeclaredItems(search, query, request.scope) }];
        return groups.map(({ name, items }) => ({
          label: name || (owned ? undefined : search.name),
          entries: items.map((item) => ({
            kind: "extension",
            value: `${id}/${item.id}`,
            label: item.title,
            detail: item.description,
            disabled: item.disabled,
            contributor,
            item,
          })),
        }));
      }),
    [lists, results, source, query, t],
  );

  // The last list with more pages is the one the user scrolled to the end of. All only shows the
  // first page.
  const next =
    source &&
    requests.findLast((request) => {
      const { status, result } = results.get(request);
      return status === "ready" && result?.cursor;
    });
  return {
    sections,
    /** The extension the source belongs to. */
    owner: lists.find(({ contributor }) => contributor.id === source)?.contributor,
    loading: requests.some((request) => results.get(request).status === "loading"),
    failed: requests.some((request) => results.get(request).status === "failed"),
    loadMore: next ? () => session.loadMore(next) : undefined,
    /** Loads what is shown by then, which can be another list than the one of the selection. */
    reload: ({ extension, search }: ExtensionSearchSource) => {
      session.invalidate(extension.id, search.id);
      setRevision((current) => current + 1);
    },
  };
}
