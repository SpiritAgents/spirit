import { AsyncLocalStorage } from "node:async_hooks";

import {
  buildResponseFromCachedResult,
  captureGitHubResponseHeaders,
  type GitHubHttpCache,
} from "./github-cache.js";
import { GITHUB_API_BASE_URL } from "./oauth-config.js";

interface GitHubRequestContext {
  fetch?: typeof fetch;
  signal?: AbortSignal;
  refreshAccessToken?: (rejectedAccessToken: string) => Promise<string | undefined>;
  cache?: GitHubHttpCache;
}

export interface GitHubFetchInit extends RequestInit {
  bypassCache?: boolean;
  cacheTtlMs?: number;
}

const requests = new AsyncLocalStorage<GitHubRequestContext>();

export function withGitHubRequest<T>(options: GitHubRequestContext, run: () => T): T {
  return requests.run(options, run);
}

/** Uses the injected transport without inheriting the caller's cancellation or retry behavior. */
export function githubFetchDetached(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const request = requests.getStore();
  return (request?.fetch ?? globalThis.fetch)(input, init);
}

export function githubFetch(input: RequestInfo | URL, init?: GitHubFetchInit): Promise<Response> {
  const request = requests.getStore();
  const { bypassCache, cacheTtlMs, ...fetchInit } = init ?? {};
  const perform = async (
    requestInit?: RequestInit,
    overrideSignal?: AbortSignal,
  ): Promise<Response> => {
    const signals = overrideSignal
      ? [overrideSignal]
      : [request?.signal, requestInit?.signal].filter((signal): signal is AbortSignal =>
          Boolean(signal),
        );
    const signal = signals.length ? AbortSignal.any(signals) : undefined;
    signal?.throwIfAborted();
    return (request?.fetch ?? globalThis.fetch)(input, {
      ...requestInit,
      ...(signal ? { signal } : {}),
    });
  };
  const initialSignals = [request?.signal, fetchInit.signal].filter(
    (signal): signal is AbortSignal => Boolean(signal),
  );
  const callerSignal = initialSignals.length ? AbortSignal.any(initialSignals) : undefined;
  callerSignal?.throwIfAborted();

  const method = (
    fetchInit.method ?? (input instanceof Request ? input.method : "GET")
  ).toUpperCase();
  const urlString = input instanceof Request ? input.url : String(input);
  const cache = request?.cache;
  const headers = requestHeaders(input, fetchInit);
  const bearerToken = extractBearerToken(headers);

  const canUseCache =
    Boolean(cache) &&
    !bypassCache &&
    method === "GET" &&
    Boolean(bearerToken) &&
    !headers.has("If-None-Match") &&
    urlString.startsWith(`${GITHUB_API_BASE_URL}/`);

  if (canUseCache && cache && bearerToken) {
    const acceptHeader = headers.get("accept") ?? "";
    const cached = cache.get(bearerToken, urlString, acceptHeader);
    if (cached?.fresh) {
      return Promise.resolve(buildResponseFromCachedResult(cached.entry));
    }

    return cache
      .runCoalesced(
        bearerToken,
        urlString,
        callerSignal,
        async (sharedSignal) => {
          const rechecked = cache.get(bearerToken, urlString, acceptHeader);
          if (rechecked?.fresh) {
            return rechecked.entry;
          }
          const staleEntry = rechecked?.entry;
          const generationAtStart = cache.generation();
          const requestHeadersWithEtag = new Headers(headers);
          if (staleEntry?.etag) {
            requestHeadersWithEtag.set("If-None-Match", staleEntry.etag);
          }

          let activeToken = bearerToken;
          let response = await perform(
            { ...fetchInit, headers: requestHeadersWithEtag },
            sharedSignal,
          );
          if (response.status === 401 && request?.refreshAccessToken) {
            const refreshed = await request.refreshAccessToken(activeToken);
            if (refreshed && refreshed !== activeToken) {
              activeToken = refreshed;
              const retryHeaders = new Headers(headers);
              retryHeaders.set("Authorization", `Bearer ${refreshed}`);
              response = await perform({ ...fetchInit, headers: retryHeaders }, sharedSignal);
            }
          }

          if (response.status === 304 && staleEntry) {
            const nextEtag = response.headers.get("etag")?.trim() || undefined;
            const touched =
              generationAtStart === cache.generation()
                ? (cache.touch(activeToken, urlString, cacheTtlMs, nextEtag, acceptHeader) ??
                  staleEntry)
                : staleEntry;
            return {
              status: touched.status,
              bodyText: touched.bodyText,
              headers: touched.headers,
            };
          }

          const bodyText = await response.text();
          if (response.ok) {
            if (generationAtStart === cache.generation()) {
              cache.set(
                activeToken,
                urlString,
                {
                  status: response.status,
                  bodyText,
                  headers: response.headers,
                  ttlMs: cacheTtlMs,
                },
                acceptHeader,
              );
            }
            return {
              status: response.status,
              bodyText,
              headers: captureGitHubResponseHeaders(response.headers),
            };
          }

          if (
            response.status === 401 ||
            response.status === 403 ||
            response.status === 404 ||
            response.status === 410
          ) {
            cache.delete(bearerToken, urlString, acceptHeader);
            if (activeToken !== bearerToken) {
              cache.delete(activeToken, urlString, acceptHeader);
            }
          }

          return {
            status: response.status,
            bodyText,
            headers: Array.from(response.headers.entries()),
          };
        },
        acceptHeader,
      )
      .then(buildResponseFromCachedResult);
  }

  return perform(fetchInit).then(async (response) => {
    if (response.status !== 401 || !request?.refreshAccessToken) return response;

    const rejectedAccessToken = extractBearerToken(headers);
    if (!rejectedAccessToken) return response;
    const accessToken = await request.refreshAccessToken(rejectedAccessToken);
    if (!accessToken || accessToken === rejectedAccessToken) return response;

    headers.set("Authorization", `Bearer ${accessToken}`);
    return perform({ ...fetchInit, headers });
  });
}

function extractBearerToken(headers: Headers): string | undefined {
  const authorization = headers.get("Authorization");
  return authorization?.match(/^Bearer\s+(.+)$/iu)?.[1]?.trim() || undefined;
}

function requestHeaders(input: RequestInfo | URL, init?: RequestInit): Headers {
  const headers = new Headers(input instanceof Request ? input.headers : undefined);
  if (init?.headers) {
    new Headers(init.headers).forEach((value, key) => headers.set(key, value));
  }
  return headers;
}
