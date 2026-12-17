import assert from "node:assert/strict";
import { parseHTML } from "linkedom";
import { test } from "vitest";

import {
  CRASH_PAGE_RELOAD_URL,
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

test("crash page offers recovery and feedback links", () => {
  const feedbackUrl = "https://example.test/issues/new?title=test";
  const html = buildCrashPageHtml(
    {
      title: "Crash",
      description: "Renderer exited.",
      reloadLabel: "Reload",
      reportLabel: "Report",
    },
    "Reason: crashed",
    {},
    { url: feedbackUrl },
    { url: CRASH_PAGE_RELOAD_URL },
  );
  const { document } = parseHTML(html);
  const actions = Object.fromEntries(
    [...document.querySelectorAll("a")].map((link) => [
      link.textContent.trim(),
      link.getAttribute("href"),
    ]),
  );
  assert.deepEqual(actions, { Reload: CRASH_PAGE_RELOAD_URL, Report: feedbackUrl });
});

test("crash page emits lang and dir attributes and isolates technical logs as LTR", () => {
  const rtlHtml = buildCrashPageHtml(
    {
      title: "Crash",
      description: "Renderer exited.",
      lang: "ar-SA",
    },
    "Error: stack trace",
  );
  const { document: rtlDoc } = parseHTML(rtlHtml);
  assert.equal(rtlDoc.documentElement.getAttribute("lang"), "ar-SA");
  assert.equal(rtlDoc.documentElement.getAttribute("dir"), "rtl");
  assert.equal(rtlDoc.querySelector("pre")?.getAttribute("dir"), "ltr");

  const overrideHtml = buildCrashPageHtml(
    {
      title: "Crash",
      description: "Renderer exited.",
      lang: "en-US",
      dir: "rtl",
    },
    "Error: stack trace",
  );
  const { document: overrideDoc } = parseHTML(overrideHtml);
  assert.equal(overrideDoc.documentElement.getAttribute("dir"), "rtl");

  for (const [lang, expectedDir] of [
    ["ar-Latn", "ltr"],
    ["en-US-x-arab", "ltr"],
    ["az-Arab", "rtl"],
  ]) {
    const html = buildCrashPageHtml(
      { title: "Crash", description: "Renderer exited.", lang },
      "Error: stack trace",
    );
    const { document: doc } = parseHTML(html);
    assert.equal(doc.documentElement.getAttribute("dir"), expectedDir, `lang=${lang}`);
  }
});
