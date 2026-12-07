/** @vitest-environment jsdom */

import "./setup";

import { render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { MinimalToolCallCard } from "@/components/minimal-tool-call-card";
import i18n from "@/lib/i18n";
import type { ToolBlockSnapshot } from "@/types";

afterEach(async () => {
  await i18n.changeLanguage("en-US");
});

test("a failed tool summary shows the failed status in the UI language", async () => {
  await i18n.changeLanguage("zh-Hans-CN");
  const tool: ToolBlockSnapshot = {
    toolCallId: "call-read",
    toolName: "read_file",
    phase: "failed",
    headline: "读取",
    headlineDetail: "src/a.ts",
    detailLines: [],
  };

  render(<MinimalToolCallCard tool={tool} />);

  expect(screen.getByText("失败")).toBeTruthy();
});
