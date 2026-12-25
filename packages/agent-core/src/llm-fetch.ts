import { createRequire } from "node:module";
import { product } from "@spiritagent/product";

import { Agent, fetch as undiciFetch, FormData as UndiciFormData } from "undici";

import { observeLlmFetchResponse } from "./llm-retry.js";

export const SPIRIT_UA_PRODUCT = encodeURIComponent(product.name);

const require = createRequire(import.meta.url);
const defaultClientVersion = (require("../package.json") as { version: string }).version;

let llmDispatcher: Agent | undefined;
let configuredClientVersion: string = defaultClientVersion;
let llmFetchTransportOverride: typeof fetch | undefined;

interface LlmDispatcherOptions {
  /** H2 adds little value for LLM requests and shares session-level failures across streams. */
  allowH2: false;
  pipelining: number;
}

export interface LlmDispatcherConstruction {
  kind: "standard";
  options: LlmDispatcherOptions;
}

const llmDispatcherConstructions: LlmDispatcherConstruction[] = [];

/** @internal Unit tests read recorded dispatcher options instead of waiting on real timeouts. */
export function getLlmDispatcherConstructionsForTests(): readonly LlmDispatcherConstruction[] {
  return llmDispatcherConstructions.map((entry) => ({
    kind: entry.kind,
    options: { ...entry.options },
  }));
}

/** @internal Unit tests may replace the underlying transport after UA merge. */
export function setLlmFetchTransportOverrideForTests(fetchImpl: typeof fetch | undefined): void {
  llmFetchTransportOverride = fetchImpl;
}

export function buildSpiritUserAgent(version: string): string {
  return `${SPIRIT_UA_PRODUCT}/${version.trim()}`;
}

export function configureLlmClientVersion(version: string): void {
  const trimmed = version.trim();
  if (trimmed.length === 0) {
    return;
  }
  configuredClientVersion = trimmed;
}

export function mergeLlmFetchInit(init?: RequestInit): RequestInit {
  const userAgent = buildSpiritUserAgent(configuredClientVersion);
  const sourceHeaders = init?.headers;

  if (sourceHeaders instanceof Headers) {
    const headers = new Headers(sourceHeaders);
    headers.set("User-Agent", userAgent);
    return { ...init, headers };
  }

  const headers = new Headers();
  if (Array.isArray(sourceHeaders)) {
    for (const [key, value] of sourceHeaders) {
      headers.append(key, value);
    }
  } else if (sourceHeaders && typeof sourceHeaders === "object") {
    for (const [key, value] of Object.entries(sourceHeaders)) {
      if (value !== undefined) {
        headers.set(key, value);
      }
    }
  }
  headers.set("User-Agent", userAgent);
  return { ...init, headers };
}

function llmDispatcherInstance(): Agent {
  if (llmDispatcher === undefined) {
    const options: LlmDispatcherOptions = {
      allowH2: false,
      pipelining: 0,
    };
    llmDispatcherConstructions.push({ kind: "standard", options });
    llmDispatcher = new Agent(options);
  }
  return llmDispatcher;
}

/** LLM outbound requests use HTTP/1.1-only dispatchers. */
export function getLlmFetch(): typeof fetch {
  const dispatcher = llmDispatcherInstance();
  const fetchWithDispatcher = async (input: RequestInfo | URL, init?: RequestInit) => {
    const mergedInit = mergeLlmFetchInit(init);
    if (llmFetchTransportOverride) {
      return observeLlmFetchResponse(
        (await llmFetchTransportOverride(input, mergedInit)) as Response,
      );
    }
    // Node's built-in FormData and this dispatcher use different private field brands.
    let body: RequestInit["body"] | UndiciFormData = mergedInit.body;
    if (body instanceof FormData) {
      const form = new UndiciFormData();
      for (const [name, value] of body) form.append(name, value);
      body = form;
    }
    const response = await undiciFetch(
      input as Parameters<typeof undiciFetch>[0],
      { ...mergedInit, body, dispatcher } as Parameters<typeof undiciFetch>[1],
    );
    // undici's fetch/Response declarations diverge structurally from lib.dom's global fetch/Response.
    return observeLlmFetchResponse(response as unknown as Response);
  };
  return fetchWithDispatcher as unknown as typeof fetch;
}
