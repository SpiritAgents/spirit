import assert from "node:assert/strict";
import { SPIRIT_GLASS_LOGO_PATH } from "@spiritagent/brand/src/constants.js";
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

test("crash page includes draggable top bar and Reload recovery action alongside feedback link", () => {
  const html = buildCrashPageHtml(
    {
      title: "Spirit has Crashed",
      description: "Renderer exited.",
      reloadLabel: "Reload",
      reportLabel: "Report on GitHub",
    },
    "Reason: crashed",
    {},
    { url: "https://github.com/SpiritAgents/spirit/issues/new?title=test" },
    { url: CRASH_PAGE_RELOAD_URL },
  );
  assert.match(html, /-webkit-app-region:\s*drag/);
  assert.match(html, /-webkit-app-region:\s*no-drag/);

  const { document } = parseHTML(html);
  const dragRegion = document.querySelector("body > .titlebar-drag-region");
  assert.ok(dragRegion);
  assert.equal(dragRegion.getAttribute("aria-hidden"), "true");

  const reloadLink = document.querySelector(".actions a.reload-button");
  assert.ok(reloadLink);
  assert.equal(reloadLink.getAttribute("href"), CRASH_PAGE_RELOAD_URL);
  assert.equal(reloadLink.textContent?.trim(), "Reload");

  const reportLink = document.querySelector(".actions a.report-button");
  assert.ok(reportLink);
  assert.equal(
    reportLink.getAttribute("href"),
    "https://github.com/SpiritAgents/spirit/issues/new?title=test",
  );
  assert.equal(reportLink.textContent?.trim(), "Report on GitHub");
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
  assert.match(rtlHtml, /html\[dir="rtl"\]\s+h1\s*\{\s*letter-spacing:\s*0;/u);

  const ltrHtml = buildCrashPageHtml(
    {
      title: "Crash",
      description: "Renderer exited.",
      lang: "en-US",
    },
    "Error: stack trace",
  );
  const { document: ltrDoc } = parseHTML(ltrHtml);
  assert.equal(ltrDoc.documentElement.getAttribute("lang"), "en-US");
  assert.equal(ltrDoc.documentElement.getAttribute("dir"), "ltr");
  assert.equal(ltrDoc.querySelector("pre")?.getAttribute("dir"), "ltr");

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

test("crash page uses plus-lighter on dark muted text only when native translucency is off", () => {
  const opaqueHtml = buildCrashPageHtml(
    { title: "Crash", description: "Renderer exited." },
    "Log",
    { translucency: false },
  );
  assert.match(opaqueHtml, /--translucent-text-blend:\s*plus-lighter;/u);
  assert.match(
    opaqueHtml,
    /p\.description\s*\{[\s\S]*mix-blend-mode:\s*var\(--translucent-text-blend\);/u,
  );

  const translucentHtml = buildCrashPageHtml(
    { title: "Crash", description: "Renderer exited." },
    "Log",
    { translucency: true },
  );
  assert.doesNotMatch(translucentHtml, /--translucent-text-blend:\s*plus-lighter;/u);
  assert.match(
    translucentHtml,
    /@media\s*\(prefers-color-scheme:\s*dark\)\s*\{[\s\S]*--translucent-text-blend:\s*normal;/u,
  );
});
