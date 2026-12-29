import { normalizeEffortToken } from "@spiritagent/provider";
import { resolveSpiritDataDir } from "../../../../packages/config/dist/data-paths.js";
import { disableMacKeychainInteraction } from "../../../../packages/config/dist/macos-keychain.js";
import {
  activate,
  CHATGPT_PROVIDER_ID,
} from "../../../../packages/extensions/dist/resources/built-in/extensions/chatgpt/index.mjs";
import { CHATGPT_OAUTH_RESOURCE, CHATGPT_OAUTH_TOKEN_URL } from "../src/oauth.ts";
import { issueAccessToken } from "./preview-token.mjs";

// Offline requests still exercise extension serialization and SDK usage decoding.
function fixture(body) {
  const prediction = body.tool_choice === "none";
  const text = prediction ? '{"suggestion":null}' : "OK";
  const response = {
    id: "resp_fixture",
    model: body.model,
    created_at: 1,
    status: "completed",
    prompt_cache_key: body.prompt_cache_key,
    tool_choice: body.tool_choice,
    usage: {
      input_tokens: 10,
      output_tokens: 4,
      total_tokens: 14,
      input_tokens_details: { cached_tokens: 0 },
    },
  };
  const events = [
    { type: "response.created", response },
    {
      type: "response.output_item.added",
      output_index: 0,
      item: { id: "m1", type: "message", role: "assistant", content: [] },
    },
    {
      type: "response.output_text.delta",
      item_id: "m1",
      output_index: 0,
      content_index: 0,
      delta: text,
    },
    { type: "response.completed", response },
  ];
  return new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });
}

async function observe(response, key) {
  // Responses emits one JSON payload per data line. Discard all content after comparison.
  const lines = (await response.text()).split(/\r?\n/);
  for (const line of lines) {
    if (!line.startsWith("data:")) continue;
    const data = line.slice(5).trim();
    if (!data || data === "[DONE]") continue;
    const event = JSON.parse(data);
    if (event.type === "response.completed") {
      const returned = event.response?.prompt_cache_key;
      const usage = event.response?.usage;
      return {
        responseKeyMatches: typeof returned === "string" ? returned === key : null,
        hasCacheReadTokens: typeof usage?.input_tokens_details?.cached_tokens === "number",
        hasReasoningTokens: typeof usage?.output_tokens_details?.reasoning_tokens === "number",
      };
    }
  }
  throw new Error("Missing completed response.");
}

export async function createCacheEvalTarget({ instanceId, effort, live, transport }) {
  const level = normalizeEffortToken(effort);
  if (effort && !level) throw new Error("Invalid effort.");
  if (live) disableMacKeychainInteraction();

  let login;
  let requests = 0;
  let current;
  let firstTools;
  let observation;
  const unavailable = () => {
    throw new Error("Unavailable in a cache eval.");
  };
  const instance = await activate().providers[CHATGPT_PROVIDER_ID].createInstance({
    instanceId,
    config: { webSearchEnabled: true },
    credentials: {
      get: unavailable,
      update: unavailable,
      async getAccessToken(slot, rejected) {
        if (slot !== "oauth" || rejected !== undefined) return unavailable();
        if (!live) return "offline";
        // Use the managed login lock and rotation path once across catalog and turns.
        return (login ??= issueAccessToken(
          { instanceId },
          {
            dataDir: resolveSpiritDataDir(),
            fetch(url, init) {
              if (String(url) !== CHATGPT_OAUTH_TOKEN_URL || init?.method !== "POST")
                return unavailable();
              return fetch(url, {
                ...init,
                redirect: "error",
                signal: AbortSignal.timeout(30_000),
              });
            },
          },
        ));
      },
    },
    assets: { read: unavailable, save: unavailable },
    log: { debug() {}, info() {}, warn() {}, error() {} },
    signal: AbortSignal.timeout(210_000),
    async fetch(url, init) {
      if (String(url) === CHATGPT_OAUTH_RESOURCE + "/models" && (init?.method ?? "GET") === "GET") {
        return live
          ? transport(url, { ...init, redirect: "error" })
          : Response.json({ models: [] });
      }
      if (
        String(url) !== CHATGPT_OAUTH_RESOURCE + "/responses" ||
        init?.method !== "POST" ||
        ++requests > 4
      )
        return unavailable();
      const body = JSON.parse(init.body);
      const key = new Headers(init.headers).get("session-id");
      const tools = JSON.stringify(body.tools);
      firstTools ??= tools;
      if (
        !key ||
        key !== current?.promptCacheKey ||
        key !== body.prompt_cache_key ||
        body.store !== false ||
        !body.stream ||
        (current.purpose === "composer-prediction" && body.tool_choice !== "none")
      )
        return unavailable();
      const response = live ? await transport(url, { ...init, redirect: "error" }) : fixture(body);
      observation = observe(response.clone(), key)
        .then((observed) => ({
          sameTools: tools === firstTools,
          selectionDisabled: body.tool_choice === "none",
          ...observed,
        }))
        .catch(() => null);
      return response;
    },
  });
  return {
    providerDisplayName: "ChatGPT",
    chat: {
      streamTurn(request) {
        current = request;
        observation = undefined;
        return instance.chat.streamTurn(request);
      },
    },
    knobs: level && level !== "default" ? { effort: level } : {},
    async observations() {
      const result = await observation;
      if (!result) throw new Error("Missing wire observations.");
      return result;
    },
  };
}
