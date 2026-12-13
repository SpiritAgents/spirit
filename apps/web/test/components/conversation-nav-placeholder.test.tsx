/** @vitest-environment jsdom */

import "./setup";

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";

import { ConversationNavPlaceholder } from "@/components/conversation/conversation-nav-placeholder";

test("ConversationNavPlaceholder exposes status role with localized loading label", () => {
  const { container } = render(<ConversationNavPlaceholder />);

  const status = screen.getByRole("status", { name: "Loading" });
  expect(status.getAttribute("data-spirit-surface")).toBe("conversation-nav-placeholder");

  const spinner = container.querySelector("[data-slot='spinner']");
  expect(spinner).not.toBeNull();
  expect(spinner?.getAttribute("aria-hidden")).toBe("true");
  expect(spinner?.classList.contains("spirit-nav-placeholder-fade")).toBe(true);
  expect(spinner?.classList.contains("motion-reduce:animate-none")).toBe(true);
});

test("styles.css disables nav placeholder fade animation under html.spirit-reduce-motion", () => {
  const css = readFileSync(resolve(import.meta.dirname, "../../src/styles.css"), "utf8");
  expect(css).toMatch(
    /html\.spirit-reduce-motion\s+\.spirit-nav-placeholder-fade\s*\{[\s\S]*?opacity:\s*1;[\s\S]*?animation:\s*none;[\s\S]*?\}/,
  );
});
