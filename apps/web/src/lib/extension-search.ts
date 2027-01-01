import type {
  DesktopExtensionListItem,
  DesktopExtensionSearch,
  DesktopExtensionSearchGroup,
  DesktopExtensionSearchItem,
  DesktopExtensionSearchQueryRequest,
  DesktopExtensionSearchResult,
} from "@spiritagent/api/types";
import { matchesSearchWords, normalizeSearchText, searchWords } from "@/lib/search-words";

export type ExtensionSearchSource = {
  id: `extension:${string}`;
  extension: DesktopExtensionListItem;
  search: DesktopExtensionSearch;
  /** False while the authorization it needs is missing. */
  authorized: boolean;
};

export type ExtensionSearchRequest = Omit<
  DesktopExtensionSearchQueryRequest,
  "pickerId" | "cursor"
> & {
  /** What the results depend on besides the query. */
  workspaceRoot: string;
  locale: string;
};

export function listExtensionSearchSources(
  extensions: readonly DesktopExtensionListItem[] | undefined,
): ExtensionSearchSource[] {
  return (extensions ?? [])
    .filter((extension) => extension.enabled && extension.supportedHosts.includes("desktop"))
    .flatMap((extension) =>
      (extension.desktopSearch ?? []).map((search) => ({
        id: `extension:${extension.id}/${search.id}` as const,
        extension,
        search,
        authorized:
          !search.authorization ||
          !!extension.authorizations?.some(
            ({ id, configured }) => id === search.authorization && configured,
          ),
      })),
    );
}

/** Items declared in the manifest. Before the user types, All only shows the suggested ones. */
export function matchDeclaredItems(
  { items = [] }: DesktopExtensionSearch,
  query: string,
  scope: "all" | "tab",
): DesktopExtensionSearchItem[] {
  const words = searchWords(query);
  if (!words.length) return scope === "all" ? items.filter((item) => item.suggested) : items;
  return items.filter((item) => matchesSearchWords(normalizeSearchText(item.searchText), words));
}

const CACHE_LIMIT = 50;
/** First pages by request, the least recently used first. */
const cache = new Map<string, DesktopExtensionSearchResult>();

function requestKey(request: ExtensionSearchRequest): string {
  const { extensionId, contributionId, scope, path, query, workspaceRoot, locale } = request;
  return JSON.stringify([extensionId, contributionId, scope, path, query, workspaceRoot, locale]);
}

function contributionKey({ extensionId, contributionId }: ExtensionSearchRequest): string {
  return JSON.stringify([extensionId, contributionId]);
}

function remember(key: string, result: DesktopExtensionSearchResult): void {
  cache.delete(key);
  cache.set(key, result);
  if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!);
}

/** Forget results of extensions that were removed, turned off, or signed out. */
export function pruneExtensionSearchCache(
  extensions: readonly DesktopExtensionListItem[] | undefined,
): void {
  if (!extensions) return;
  const available = new Set(
    listExtensionSearchSources(extensions)
      .filter(({ authorized }) => authorized)
      .map(({ extension, search }) => JSON.stringify([extension.id, search.id])),
  );
  for (const key of cache.keys()) {
    const [extensionId, contributionId] = JSON.parse(key) as string[];
    if (!available.has(JSON.stringify([extensionId, contributionId]))) cache.delete(key);
  }
}

type SearchState = {
  /** Stale results stay listed until their list is shown and loaded again. */
  status: "loading" | "ready" | "failed" | "stale";
  result?: DesktopExtensionSearchResult;
  loadingMore?: boolean;
  /** Cursors of the pages listed so far. */
  cursors?: readonly string[];
};
const LOADING: SearchState = { status: "loading" };

/**
 * Results of one opened picker. Each request loads once, showing what the last picker cached in
 * the meantime.
 */
export class ExtensionSearchSession {
  // `randomUUID` is missing when Web Host is opened over plain HTTP from another device.
  private readonly id = crypto.getRandomValues(new Uint32Array(4)).join("-");
  private readonly states = new Map<string, SearchState>();
  /** The last request of each contribution. The host cancels the ones before it. */
  private readonly latest = new Map<string, { key: string }>();
  /** The last results of each list, whatever the query. */
  private readonly settled = new Map<string, DesktopExtensionSearchResult>();
  private readonly listeners = new Set<() => void>();
  // A new object for every change, so memoized readers notice it.
  private snapshot = { get: (request: ExtensionSearchRequest) => this.get(request) };

  constructor(
    private readonly query: (
      request: DesktopExtensionSearchQueryRequest,
    ) => Promise<DesktopExtensionSearchResult | null>,
  ) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = () => this.snapshot;

  private get(request: ExtensionSearchRequest): SearchState {
    const key = requestKey(request);
    const state = this.states.get(key) ?? LOADING;
    const cached = state.result ?? cache.get(key);
    if (cached) return { ...state, result: cached };
    if (state.status === "failed") return state;
    // Until the extension answers, keep the results that still match what the user typed.
    const words = searchWords(request.query);
    if (!words.length) return state;
    const list = requestKey({ ...request, query: "" });
    // The last response, current list and shared cache can all point to the same first page.
    const pages = new Set([this.settled.get(list), this.states.get(list)?.result, cache.get(list)]);
    for (const listed of pages) {
      const groups = (listed?.groups ?? [])
        .map(({ name, items }) => ({
          name,
          items: items.filter(({ title, label = "", description = "" }) =>
            matchesSearchWords(normalizeSearchText(`${title} ${label} ${description}`), words),
          ),
        }))
        .filter(({ items }) => items.length);
      if (groups.length) return { ...state, result: { groups } };
    }
    return state;
  }

  load(request: ExtensionSearchRequest): void {
    const key = requestKey(request);
    const status = this.states.get(key)?.status;
    const pending = status === "loading" && this.latest.get(contributionKey(request))?.key === key;
    if (status !== "ready" && !pending) void this.fetch(request);
  }

  /** A selection can change every list of its contribution. They load again when shown. */
  invalidate(extensionId: string, contributionId: string): void {
    for (const [key, state] of this.states) {
      const [extension, contribution] = JSON.parse(key) as string[];
      if (extension === extensionId && contribution === contributionId) {
        this.states.set(key, { ...state, status: "stale" });
      }
    }
  }

  loadMore(request: ExtensionSearchRequest): void {
    const state = this.states.get(requestKey(request));
    if (state?.status === "ready" && state.result?.cursor && !state.loadingMore) {
      void this.fetch(request, state.result);
    }
  }

  private async fetch(
    request: ExtensionSearchRequest,
    previous?: DesktopExtensionSearchResult,
  ): Promise<void> {
    const key = requestKey(request);
    const { workspaceRoot: _workspaceRoot, locale: _locale, ...query } = request;
    const contribution = contributionKey(request);
    const current = { key };
    this.latest.set(contribution, current);
    const state = this.states.get(key);
    this.set(key, previous ? { ...state!, loadingMore: true } : { ...state, status: "loading" });
    const result = await this.query({
      ...query,
      pickerId: this.id,
      ...(previous?.cursor ? { cursor: previous.cursor } : {}),
    }).catch(() => undefined);

    const latest = this.latest.get(contribution);
    // A newer request for this list settles it.
    if (latest !== current && latest?.key === key) return;
    // An answer from before a selection is still outdated.
    const status = this.states.get(key)?.status === "stale" ? "stale" : "ready";
    if (previous) {
      const cursors = [...(state?.cursors ?? []), previous.cursor!];
      // Keep what is listed. A replaced request can load the page again.
      this.set(key, {
        status: result === undefined ? "failed" : status,
        result: result ? appendPage(previous, result, cursors) : previous,
        cursors: result ? cursors : state?.cursors,
      });
    } else if (result) {
      remember(key, result);
      this.settled.set(requestKey({ ...request, query: "" }), result);
      this.set(key, { status, result });
    } else if (result === null) {
      this.states.delete(key);
    } else {
      this.set(key, { ...this.states.get(key), status: "failed" });
    }
  }

  private set(key: string, state: SearchState): void {
    this.states.set(key, state);
    this.snapshot = { get: (request) => this.get(request) };
    for (const listener of this.listeners) listener();
  }
}

function appendPage(
  previous: DesktopExtensionSearchResult,
  next: DesktopExtensionSearchResult,
  cursors: readonly string[],
): DesktopExtensionSearchResult {
  const groups: DesktopExtensionSearchGroup[] = previous.groups.map((group) => ({
    ...group,
    items: [...group.items],
  }));
  const listed = new Set(groups.flatMap(({ items }) => items.map(({ id }) => id)));
  for (const { name, items } of next.groups) {
    let group = groups.find((candidate) => candidate.name === name);
    if (!group) groups.push((group = { name, items: [] }));
    group.items.push(...items.filter(({ id }) => !listed.has(id)));
  }
  // A repeated cursor would load the same pages forever.
  const { cursor } = next;
  return { groups, ...(cursor && !cursors.includes(cursor) ? { cursor } : {}) };
}
