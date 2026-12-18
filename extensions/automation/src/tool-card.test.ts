import { InMemoryTransport } from "@modelcontextprotocol/server";
import {
  SPIRIT_TOOL_CARD_KEY,
  type SpiritDesktopActionHost,
  type SpiritMcpToolCard,
} from "@spiritagent/extension-sdk";
import { FALLBACK_LANGUAGE, VALID_LANGUAGES } from "@spiritagent/i18n/ui-locale";
import { expect, test } from "vitest";

import { resources } from "./locales.js";
import { createAutomationMcpServer, createAutomationMcpTool } from "./mcp.js";

test("one tool list carries schedule details for every supported display language", async () => {
  const [client, transport] = InMemoryTransport.createLinkedPair();
  const server = createAutomationMcpServer(
    {
      host: {} as SpiritDesktopActionHost,
      product: { name: "Spirit" },
      locale: "en-US",
      signal: new AbortController().signal,
    },
    {
      async validate() {
        throw new Error("Unexpected validation during discovery");
      },
      async save() {
        throw new Error("Unexpected save during discovery");
      },
    },
    { registrationGeneration: () => "unused" },
    createAutomationMcpTool(),
  );
  await server.connect(transport);
  await client.start();
  let nextId = 1;
  async function request(method: string, params: Record<string, unknown> = {}) {
    const id = nextId++;
    const reply = Promise.withResolvers<unknown>();
    client.onmessage = (message) => {
      if ("id" in message && message.id === id) {
        if ("result" in message) reply.resolve(message.result);
        else reply.reject(new Error(JSON.stringify(message)));
      }
    };
    await client.send({ jsonrpc: "2.0", id, method, params });
    return reply.promise;
  }
  try {
    await request("initialize", {
      protocolVersion: "2025-11-25",
      capabilities: { experimental: { [SPIRIT_TOOL_CARD_KEY]: {} } },
      clientInfo: { name: "test", version: "1.0.0" },
    });
    await client.send({ jsonrpc: "2.0", method: "notifications/initialized" });
    const list = (await request("tools/list")) as {
      tools: { name: string; _meta: Record<string, SpiritMcpToolCard> }[];
    };
    const card = list.tools.find((tool) => tool.name === "create_automation")?.["_meta"][
      SPIRIT_TOOL_CARD_KEY
    ];
    for (const language of VALID_LANGUAGES) {
      const details =
        language === FALLBACK_LANGUAGE ? card?.details : card?.localizedDetails?.[language];
      const hourly = details?.find((entry) => entry.when?.equals === "hourly");
      expect(hourly?.parts).toEqual([resources[language].translation.automations.schedule.hourly]);
    }
  } finally {
    await server.close();
    await client.close();
  }
});
