import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

const homePageSource = readFileSync(
  new URL("../src/components/home-page.tsx", import.meta.url),
  "utf8",
);
const heroSource = readFileSync(new URL("../src/components/hero.tsx", import.meta.url), "utf8");
const siteLayoutSource = readFileSync(new URL("../src/lib/site-layout.ts", import.meta.url), "utf8");

test("HomePage renders Hero inside the <main> landmark", () => {
  const mainOpen = homePageSource.indexOf("<main");
  const mainClose = homePageSource.indexOf("</main>");
  const heroTag = homePageSource.indexOf("<Hero");

  assert.ok(mainOpen !== -1 && mainClose !== -1, "expected <main> landmark in HomePage");
  assert.ok(heroTag > mainOpen && heroTag < mainClose, "expected <Hero /> inside <main>");
});

test("Hero separates multi-line headline segments with whitespace and <br />", () => {
  assert.ok(
    heroSource.includes("<br />"),
    "expected Hero headline to separate lines with <br />",
  );
  assert.ok(
    heroSource.includes('{" "}'),
    "expected Hero headline to preserve word-separating space in textContent across lines",
  );
  assert.ok(
    heroSource.includes("pt-28 sm:pt-36 lg:pt-48"),
    "expected responsive Hero top padding for mobile viewports",
  );
  assert.ok(
    siteLayoutSource.includes("min-h-[24rem] sm:h-[min(84vh,46rem)] sm:min-h-[36rem]"),
    "expected compact mobile min-height for HERO_DESKTOP_WINDOW_FRAME_CLASS",
  );
});

test("Hero renders SpiritDesktopWindow on a static new thread with tools closed and no mode switcher", () => {
  assert.ok(
    heroSource.includes('initialSessionKey="new"'),
    "expected Hero desktop window to start on a new thread",
  );
  assert.ok(
    heroSource.includes("initialWorkspaceToolsOpen={false}"),
    "expected Hero desktop window to close the right workspace tools panel by default",
  );
  assert.ok(
    heroSource.includes("demoPlaybackActive={false}"),
    "expected Hero desktop window to disable auto-playback animation",
  );
  assert.ok(
    !heroSource.includes("previewModeAria"),
    "expected Hero to omit the removed Agent/Design mode switcher",
  );
});

test("all locale hero headlines split cleanly into non-empty lines", () => {
  const localesDir = new URL("../src/i18n/locales/", import.meta.url);
  const localeFiles = readdirSync(localesDir).filter((file) => file.endsWith(".json"));
  assert.ok(localeFiles.length >= 10, "expected all site locale JSON files");

  for (const file of localeFiles) {
    const parsed = JSON.parse(readFileSync(new URL(file, localesDir), "utf8")) as {
      hero?: { headline?: string };
    };
    const headline = parsed.hero?.headline;
    assert.equal(typeof headline, "string", `${file}: missing hero.headline`);
    const lines = headline!.split("\n");
    assert.ok(lines.length >= 2, `${file}: expected multi-line hero.headline`);
    for (const line of lines) {
      assert.ok(line.trim().length > 0, `${file}: empty line in hero.headline`);
    }
    const joined = lines.join(" ");
    assert.ok(!joined.includes("agentbuilt"), `${file}: concatenated words in headline`);
    assert.ok(!joined.includes(",der"), `${file}: missing space after comma across line break`);
  }
});
