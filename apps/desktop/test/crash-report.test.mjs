import assert from "node:assert/strict";
import { SPIRIT_GLASS_LOGO_PATH } from "@spiritagent/brand/src/constants.js";
import { parseHTML } from "linkedom";
import { test } from "vitest";

import {
  buildCrashLogText,
  buildCrashPageHtml,
  buildIssueFeedbackUrl,
  clearCrashSceneBuffer,
  escapeCrashPageHtml,
  recordCrashLog,
} from "../dist-electron/electron/crash-report.js";

const TEST_FEEDBACK_ENV = {
  version: "0.1.0",
  electronVersion: "43.3.0",
  platform: "darwin",
  arch: "arm64",
  osRelease: "25.0.0",
  packaged: false,
};

test("recordCrashLog drops empty entries and truncates long lines", () => {
  clearCrashSceneBuffer();
  recordCrashLog("main", "   \n  ");
  recordCrashLog("main", "x".repeat(1000));
  const text = buildCrashLogText({ trigger: "render-process-gone", reason: "oom" });
  assert.match(text, /x{400,}…/);
  assert.ok(!text.includes("x".repeat(1000)));
});

test("crash page escapes injected HTML and embeds no external resources or scripts", () => {
  const html = buildCrashPageHtml(
    {
      title: "Spirit has Crashed",
      description: "The renderer process terminated unexpectedly.",
    },
    "Reason: crashed\n<script>alert(1)</script>",
  );
  assert.ok(html.includes("&lt;script&gt;"));
  assert.ok(!/<script/u.test(html));
  assert.ok(!/src=/u.test(html));
  assert.ok(!/href=/u.test(html));
});

test("crash page embeds the decorative glass logo above the title", () => {
  const { document } = parseHTML(
    buildCrashPageHtml({ title: "Spirit has Crashed", description: "Renderer exited." }, "Log"),
  );
  const logo = document.querySelector("body > svg.spirit-glass-logo");
  assert.ok(logo);
  assert.equal(logo.nextElementSibling?.localName, "h1");
  assert.equal(logo.getAttribute("aria-hidden"), "true");
  assert.equal(logo.querySelector("path")?.getAttribute("d"), SPIRIT_GLASS_LOGO_PATH);
});

test("buildIssueFeedbackUrl caps the embedded log tail", () => {
  const url = buildIssueFeedbackUrl({
    trigger: "unresponsive",
    reason: "unresponsive",
    logText: `head ${"x".repeat(10_000)}`,
    env: TEST_FEEDBACK_ENV,
  });
  const body = new URL(url).searchParams.get("body") ?? "";
  assert.match(body, /\(oldest lines omitted\)/);
  assert.ok(!body.includes("head "));
  assert.ok(body.length < 10_000);
});

test("escapeCrashPageHtml escapes all html metacharacters", () => {
  assert.equal(escapeCrashPageHtml(`a&b<c>d"e`), "a&amp;b&lt;c&gt;d&quot;e");
});
