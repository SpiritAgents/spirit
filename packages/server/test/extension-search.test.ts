import { expect, test, vi } from "vitest";

import { extensionHandlers } from "../src/host-service/extensions.js";
import type { HostHandlerContext } from "../src/host-service/types.js";

test("a new search query replaces the last one of the same picker and contribution", async () => {
  const signals = new Map<string, AbortSignal>();
  const querySearch = vi.fn(({ query, signal }: { query: string; signal: AbortSignal }) => {
    signals.set(query, signal);
    return new Promise((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason));
    });
  });
  const createHostProxy = vi.fn();
  const ctx = {
    caller: { clientId: "client" },
    getExtensionRuntime: () => ({ manager: { querySearch } }),
    getExtensionHostBridge: () => ({ createHostProxy }),
  } as unknown as HostHandlerContext;
  const search = (query: string, override = {}) =>
    extensionHandlers["host.queryExtensionSearch"]!(
      {
        extensionId: "test/notes",
        contributionId: "notes",
        pickerId: "picker",
        windowId: "window",
        scope: "tab",
        path: [],
        query,
        ...override,
      },
      ctx,
    ) as Promise<unknown>;

  const first = search("a");
  void search("other picker", { pickerId: "second" });
  void search("other contribution", { contributionId: "tags" });
  const second = search("ab");
  await expect(first).resolves.toBeNull();
  expect([...signals].filter(([, signal]) => signal.aborted).map(([query]) => query)).toEqual([
    "a",
  ]);
  expect(createHostProxy).toHaveBeenCalledWith("test/notes", "client", "window");

  // The first request settled after the second started. It must not forget its replacement.
  void search("abc");
  await expect(second).resolves.toBeNull();
});
