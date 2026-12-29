import { expect, it } from "vitest";
import { parseChatArchive } from "../src/daemon/rpc-validators.js";

it("preserves submitted text boundaries and synthetic message provenance in archived history", () => {
  const llmHistory = [
    { role: "user", content: [{ type: "text", text: "meta\nText", userTextStart: 5 }] },
    { role: "user", content: [{ type: "text", text: "Prompt", source: "harness" }] },
  ];
  expect(parseChatArchive({ llmHistory }).llmHistory).toEqual(llmHistory);
});

it.each([-1, 1.5, 5, "2"])("rejects invalid user text offset %s", (userTextStart) => {
  const content = [{ type: "text", text: "Text", userTextStart }];
  expect(() => parseChatArchive({ llmHistory: [{ role: "user", content }] })).toThrow(
    /userTextStart/,
  );
});
