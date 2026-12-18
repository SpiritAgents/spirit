import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { InMemoryTransport } from "@modelcontextprotocol/client";
import { describe, expect, it } from "vitest";

import { JsonRpcPeer } from "../host-bridge/framing.js";
import { HostToolExecutorProxy } from "../host-bridge/host-tool-executor.js";
import { authorizeLazyToolGatewayRequest } from "../tool-gateway/authorize.js";
import { McpService } from "./service.js";
import { parseMcpToolCardMeta, resolveMcpToolCard, SPIRIT_TOOL_CARD_KEY } from "./tool-card.js";

const card = {
  action: "create",
  titleArguments: ["title", "body"],
  details: [
    {
      when: { argument: "section.kind", equals: "page" },
      parts: [
        { argument: "section.group", labels: ["Front", "Back"] },
        " ",
        { argument: "section.index", minimumDigits: 2 },
      ],
    },
    { parts: [{ argument: "section.label" }] },
  ],
};

function testService(
  owned: boolean,
  calls: unknown[],
  declaration: () => unknown = () => card,
): McpService {
  return new McpService("/ws", false, {
    extraConfigs: () => ({
      servers: {
        drafts: {
          transport: { type: "extension", extensionId: "local/drafts", server: "drafts" },
        },
      },
      ...(owned
        ? { extensionServerOwnership: { drafts: { extensionId: "local/drafts", viewIds: [] } } }
        : {}),
    }),
    extensionTransports: {
      isAvailable: () => true,
      open: () => {
        const [client, server] = InMemoryTransport.createLinkedPair();
        server.onmessage = (raw) => {
          const message = raw as {
            id?: unknown;
            method?: string;
            params?: Record<string, unknown>;
          };
          if (message.id === undefined) return;
          let result: unknown;
          switch (message.method) {
            case "initialize":
              result = {
                protocolVersion: message.params?.protocolVersion,
                capabilities: { tools: {} },
                serverInfo: { name: "drafts", version: "1.0.0" },
              };
              break;
            case "tools/list":
              result = {
                tools: [
                  {
                    name: "create_document",
                    description: "Create a document.",
                    inputSchema: { type: "object" },
                    _meta: { [SPIRIT_TOOL_CARD_KEY]: declaration() },
                  },
                ],
              };
              break;
            default:
              calls.push(message.params);
              result = {
                content: [{ type: "text", text: "done" }],
                structuredContent: { section: { label: "Appendix" } },
              };
          }
          void server.send({ jsonrpc: "2.0", id: message.id, result } as never);
        };
        void server.start();
        return client;
      },
      onAvailabilityChange: () => () => {},
    },
  });
}

describe("MCP tool cards", () => {
  it("resolves all matching locales from one discovery without a call and falls back to a successful result", async () => {
    const calls: unknown[] = [];
    const service = testService(true, calls, () => {
      const when = { argument: "page", equals: 1 };
      return {
        ...card,
        details: [{ when, parts: ["First"] }],
        localizedDetails: { es: [{ when, parts: ["Primera"] }] },
        resultDetail: "section.label",
      };
    });
    const proxy = new HostToolExecutorProxy(
      new JsonRpcPeer(new PassThrough(), new PassThrough()),
      service,
    );
    const preview = (page: number) =>
      proxy.requestFromCodeModeInnerCall(
        "mcp:drafts/create_document",
        JSON.stringify({ title: "Draft", page }),
      );
    try {
      await service.ensureToolingCache();
      expect(await preview(1)).toMatchObject({
        mcpToolCard: { detail: "First", localizedDetails: { es: "Primera" } },
      });
      const request = await preview(2);
      assert(service.isLazyToolGatewayToolRequest(request));
      expect(request.mcpToolCard).toEqual({ action: "create", title: "Draft" });
      expect(calls).toEqual([]);
      const output = await proxy.execute(request);
      expect(output.hostUi?.mcpToolResultDetail).toBe("Appendix");
      expect(calls).toEqual([{ name: "create_document", arguments: { title: "Draft", page: 2 } }]);
    } finally {
      await service.dispose();
    }
  });

  it.each([true, false])(
    "checks server ownership (%s) without changing approval or execution",
    async (owned) => {
      const calls: unknown[] = [];
      const service = testService(owned, calls);
      const input = { body: "Draft\nSecond line", section: { kind: "page", group: 1, index: 4 } };
      const target = {
        provider: "mcp",
        server: "drafts",
        tool: "create_document",
        arguments: input,
      };
      try {
        await service.ensureToolingCache();
        expect(service.catalogSnapshot().servers[0]?.tools).toEqual([
          { name: "create_document", description: "Create a document." },
        ]);
        const request = await service.requestFromFunctionCall("tool_call", JSON.stringify(target));
        assert(request?.kind === "lazyToolGateway");
        expect(request.mcpToolCard).toEqual(
          owned ? { action: "create", title: "Draft", detail: "Back 04" } : undefined,
        );
        expect(authorizeLazyToolGatewayRequest(request, "default")).toEqual({
          kind: "need-approval",
          approval: { kind: "lazy_tool_call", ...target },
        });
        expect(calls).toEqual([]);
        await service.executeLazyToolGatewayToolRequest(request);
        expect(calls).toEqual([{ name: "create_document", arguments: input }]);
      } finally {
        await service.dispose();
      }
    },
  );

  it("reads own fields and skips incomplete detail variants without showing partial information", () => {
    const parsed = parseMcpToolCardMeta({ [SPIRIT_TOOL_CARD_KEY]: card });
    assert(parsed);
    const input = Object.create({ title: "Inherited" }) as Record<string, unknown>;
    expect(resolveMcpToolCard(parsed, input)).toBeUndefined();
    input.body = "🌐".repeat(100);
    input.section = { kind: "page", group: 9, index: 4, label: "Appendix" };
    expect(resolveMcpToolCard(parsed, input)).toEqual({
      action: "create",
      title: "🌐".repeat(80),
      detail: "Appendix",
    });
  });

  it("ignores ambiguous formats and invalid argument paths", () => {
    const details = [{ parts: [{ argument: "index", minimumDigits: 2, labels: ["First"] }] }];
    expect(parseMcpToolCardMeta({ [SPIRIT_TOOL_CARD_KEY]: { ...card, details } })).toBeUndefined();
    expect(
      parseMcpToolCardMeta({
        [SPIRIT_TOOL_CARD_KEY]: { ...card, titleArguments: ["body..title"] },
      }),
    ).toBeUndefined();
    expect(
      parseMcpToolCardMeta({
        [SPIRIT_TOOL_CARD_KEY]: { action: "create" },
      }),
    ).toBeUndefined();
  });

  it("supports localized phase-aware headlines with optional titleArguments and array index paths", () => {
    const parsed = parseMcpToolCardMeta({
      [SPIRIT_TOOL_CARD_KEY]: {
        headline: { default: "Search", running: "Searching", succeeded: "Searched" },
        localizedHeadlines: {
          "zh-Hans-CN": { default: "搜索", running: "搜索", succeeded: "搜索" },
        },
        titleArguments: ["query", "queries.0"],
      },
    });
    assert(parsed);
    expect(resolveMcpToolCard(parsed, { queries: ["release notes"] })).toEqual({
      headlines: {
        "en-US": { default: "Search", running: "Searching", succeeded: "Searched" },
        "zh-Hans-CN": { default: "搜索" },
      },
      title: "release notes",
    });
    expect(resolveMcpToolCard(parsed, {})).toEqual({
      headlines: {
        "en-US": { default: "Search", running: "Searching", succeeded: "Searched" },
        "zh-Hans-CN": { default: "搜索" },
      },
    });
  });
});
