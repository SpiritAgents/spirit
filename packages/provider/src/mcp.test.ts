import { describe, expect, it } from "vitest";

import {
  createProviderWebSearchMcpServer,
  executeProviderWebSearch,
  providerScope,
  readProviderCallInstanceId,
  resolveProviderInstanceWithCredential,
  SPIRIT_PROVIDER_KEY,
  type ProviderInstancesAccessor,
  type ProviderWebSearchServerRegistration,
} from "./mcp.js";

function createFakeInstancesAccessor(
  instances: Array<{ instanceId: string; provider: string; baseUrl: string; apiKey?: string }>,
): ProviderInstancesAccessor {
  return {
    async listInstances(providerId) {
      return instances
        .filter((item) => providerId === undefined || item.provider === providerId)
        .map((item) => ({
          instanceId: item.instanceId,
          provider: item.provider,
          config: { baseUrl: item.baseUrl },
        }));
    },
    async getInstanceConfig(instanceId) {
      const match = instances.find((item) => item.instanceId === instanceId);
      return match ? { baseUrl: match.baseUrl } : undefined;
    },
    async getCredential(instanceId, slot) {
      if (slot !== "apiKey") return undefined;
      return instances.find((item) => item.instanceId === instanceId)?.apiKey;
    },
  };
}

describe("@spiritagent/provider/mcp", () => {
  it("builds providerScope and reads instanceId from call _meta", () => {
    expect(SPIRIT_PROVIDER_KEY).toBe("spirit/provider");
    expect(providerScope("demo-search")).toEqual({
      "spirit/provider": { provider: "demo-search" },
    });
    expect(
      readProviderCallInstanceId({
        "spirit/provider": { instanceId: "  inst-2  " },
      }),
    ).toBe("inst-2");
    expect(
      readProviderCallInstanceId({ "spirit/provider": { instanceId: "   " } }),
    ).toBeUndefined();
    expect(readProviderCallInstanceId(null)).toBeUndefined();
  });

  it("resolves targeted or first credentialed provider instance", async () => {
    const accessor = createFakeInstancesAccessor([
      { instanceId: "inst-no-key", provider: "demo", baseUrl: "https://a.invalid" },
      { instanceId: "inst-1", provider: "demo", baseUrl: "https://b.invalid", apiKey: "k-1" },
      { instanceId: "inst-2", provider: "demo", baseUrl: "https://c.invalid", apiKey: "k-2" },
    ]);

    const firstValid = await resolveProviderInstanceWithCredential({
      providerInstances: accessor,
      providerId: "demo",
      providerLabel: "Demo",
    });
    expect(firstValid.instance.instanceId).toBe("inst-1");
    expect(firstValid.credential).toBe("k-1");

    const targeted = await resolveProviderInstanceWithCredential({
      providerInstances: accessor,
      providerId: "demo",
      instanceId: "inst-2",
    });
    expect(targeted.instance.instanceId).toBe("inst-2");
    expect(targeted.credential).toBe("k-2");

    await expect(
      resolveProviderInstanceWithCredential({
        providerInstances: accessor,
        providerId: "demo",
        providerLabel: "Demo",
        instanceId: "inst-no-key",
      }),
    ).rejects.toThrow(/inst-no-key.*does not have an API key/);
  });

  it("executes web search and wires createProviderWebSearchMcpServer with _meta instance routing", async () => {
    const accessor = createFakeInstancesAccessor([
      {
        instanceId: "inst-a",
        provider: "demo-prov",
        baseUrl: "https://a.invalid/v1/",
        apiKey: "ka",
      },
      {
        instanceId: "inst-b",
        provider: "demo-prov",
        baseUrl: "https://b.invalid/v1",
        apiKey: "kb",
      },
    ]);

    const calls: Array<{ url: string; auth: string | null; body: unknown }> = [];
    const mockFetch: typeof globalThis.fetch = async (input, init) => {
      const headers = new Headers(init?.headers);
      calls.push({
        url: String(input),
        auth: headers.get("authorization"),
        body: JSON.parse(String(init?.body ?? "{}")),
      });
      return new Response(
        JSON.stringify({ items: [{ title: "Result 1", link: "https://example.invalid" }] }),
        { status: 200 },
      );
    };

    const direct = await executeProviderWebSearch(
      {
        providerId: "demo-prov",
        providerLabel: "Demo",
        resolveBaseUrl: (cfg) => String(cfg.baseUrl),
        endpointPath: "/search",
        buildRequestBody: (query) => ({ q: query }),
        normalizeResponse: (parsed) => ({
          results: (parsed as { items: unknown[] }).items,
        }),
      },
      { query: "  test query  " },
      { providerInstances: accessor, fetch: mockFetch },
    );
    expect(direct.structuredContent).toEqual({
      results: [{ title: "Result 1", link: "https://example.invalid" }],
    });
    expect(calls[0]).toEqual({
      url: "https://a.invalid/v1/search",
      auth: "Bearer ka",
      body: { q: "test query" },
    });

    let capturedRegistration: ProviderWebSearchServerRegistration | undefined;
    const fakeServer = createProviderWebSearchMcpServer({
      serverName: "demo-search",
      providerId: "demo-prov",
      providerLabel: "Demo",
      description: "Search via Demo.",
      inputSchema: {
        type: "object",
        properties: { query: { type: "string" } },
        required: ["query"],
      },
      resolveBaseUrl: (cfg) => String(cfg.baseUrl),
      endpointPath: "web_search",
      buildRequestBody: (query) => ({ search_query: query }),
      providerInstances: accessor,
      fetch: mockFetch,
      createServer: (registration) => {
        capturedRegistration = registration;
        return { registration };
      },
    });

    expect(fakeServer.registration.serverInfo).toEqual({ name: "demo-search", version: "1.0.0" });
    expect(fakeServer.registration.serverOptions.capabilities.experimental).toEqual({
      "spirit/provider": { provider: "demo-prov" },
    });
    expect(fakeServer.registration.toolConfig["_meta"]).toEqual({
      "spirit/provider": { provider: "demo-prov" },
    });

    await capturedRegistration!.handler(
      { query: "routed query" },
      { mcpReq: { _meta: { "spirit/provider": { instanceId: "inst-b" } } } },
    );
    expect(calls[1]).toEqual({
      url: "https://b.invalid/v1/web_search",
      auth: "Bearer kb",
      body: { search_query: "routed query" },
    });
  });

  it("merges buildHeaders case-insensitively and allows suppressing Authorization with undefined", async () => {
    const accessor = createFakeInstancesAccessor([
      {
        instanceId: "inst-a",
        provider: "demo-prov",
        baseUrl: "https://a.invalid/v1",
        apiKey: "secret-a",
      },
    ]);

    const capturedHeaders: Headers[] = [];
    const mockFetch: typeof globalThis.fetch = async (_input, init) => {
      capturedHeaders.push(new Headers(init?.headers));
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    };

    const baseConfig = {
      providerId: "demo-prov",
      providerLabel: "Demo",
      resolveBaseUrl: (cfg: Record<string, unknown>) => String(cfg.baseUrl),
      endpointPath: "/search",
      buildRequestBody: (query: string) => ({ q: query }),
    };

    // Lowercase authorization overrides default Bearer without duplicating the header.
    await executeProviderWebSearch(
      {
        ...baseConfig,
        buildHeaders: (cred) => ({ authorization: `Token ${cred}` }),
      },
      { query: "case-override" },
      { providerInstances: accessor, fetch: mockFetch },
    );
    expect(capturedHeaders[0]?.get("authorization")).toBe("Token secret-a");

    // Returning undefined removes Authorization cleanly for API-key header providers.
    await executeProviderWebSearch(
      {
        ...baseConfig,
        buildHeaders: (cred) => ({ Authorization: undefined, "x-api-key": cred }),
      },
      { query: "suppress-auth" },
      { providerInstances: accessor, fetch: mockFetch },
    );
    expect(capturedHeaders[1]?.has("authorization")).toBe(false);
    expect(capturedHeaders[1]?.get("x-api-key")).toBe("secret-a");

    // Adding an unrelated header keeps default Bearer Authorization intact.
    await executeProviderWebSearch(
      {
        ...baseConfig,
        buildHeaders: () => ({ "x-custom-client": "spirit" }),
      },
      { query: "extra-header" },
      { providerInstances: accessor, fetch: mockFetch },
    );
    expect(capturedHeaders[2]?.get("authorization")).toBe("Bearer secret-a");
    expect(capturedHeaders[2]?.get("x-custom-client")).toBe("spirit");
  });
});
