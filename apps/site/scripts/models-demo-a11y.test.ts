import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

const readComponent = (rel: string) =>
  readFileSync(new URL(`../src/components/${rel}`, import.meta.url), "utf8");

test("DesktopModelsPreview gates auto-demo on reduced motion + visibility and pauses on keyboard/focus", () => {
  const modelsPreview = readComponent("desktop-models-preview.tsx");
  const desktopWindow = readComponent("spirit-desktop-window.tsx");
  const mediaQueryHook = readFileSync(
    new URL("../src/lib/use-media-query.ts", import.meta.url),
    "utf8",
  );

  assert.ok(modelsPreview.includes("usePrefersReducedMotion()"));
  assert.ok(mediaQueryHook.includes("(prefers-reduced-motion: reduce)"));
  assert.ok(modelsPreview.includes("demoPlaybackActive"));
  assert.ok(desktopWindow.includes("demoPlaybackActive={demoPlaybackActive}"));
  assert.ok(modelsPreview.includes('"keydown"'));
  assert.ok(modelsPreview.includes('"focusin"'));
  assert.ok(modelsPreview.includes('"focusout"'));
  assert.ok(modelsPreview.includes("aria-label={messages.desktop.models.searchPlaceholder}"));
});

test("WindowDialog scopes Escape to the dialog and localizes the close button label", () => {
  const windowDialog = readComponent("ui/window-dialog.tsx");

  assert.ok(
    !windowDialog.includes('window.addEventListener("keydown"'),
    "WindowDialog must not attach a global window Escape listener",
  );
  assert.ok(windowDialog.includes('event.key === "Escape"'));
  assert.ok(windowDialog.includes("messages.desktop.files.closeAria"));
  assert.ok(!windowDialog.includes(">Close<"));
});

test("LandingTrioScaffold localizes placeholder emptyLabel across all locales", () => {
  const trioScaffold = readComponent("landing-trio-scaffold.tsx");
  assert.ok(!trioScaffold.includes("None."));
  assert.ok(trioScaffold.includes("placeholder.emptyLabel"));

  const localesDir = new URL("../src/i18n/locales/", import.meta.url);
  const localeFiles = readdirSync(localesDir).filter((file) => file.endsWith(".json"));
  assert.ok(localeFiles.length >= 10, "expected all 10 locale JSON files");

  for (const file of localeFiles) {
    const parsed = JSON.parse(readFileSync(new URL(file, localesDir), "utf8")) as {
      landing?: { trio?: { placeholder?: { emptyLabel?: string } } };
      desktop?: { files?: { closeAria?: string }; models?: { searchPlaceholder?: string } };
    };
    const emptyLabel = parsed.landing?.trio?.placeholder?.emptyLabel;
    const closeAria = parsed.desktop?.files?.closeAria;
    const searchPlaceholder = parsed.desktop?.models?.searchPlaceholder;

    assert.ok(
      typeof emptyLabel === "string" && emptyLabel.trim().length > 0,
      `${file}: missing landing.trio.placeholder.emptyLabel`,
    );
    assert.ok(
      typeof closeAria === "string" && closeAria.trim().length > 0,
      `${file}: missing desktop.files.closeAria`,
    );
    assert.ok(
      typeof searchPlaceholder === "string" && searchPlaceholder.trim().length > 0,
      `${file}: missing desktop.models.searchPlaceholder`,
    );
    if (file !== "en-US.json") {
      assert.notEqual(emptyLabel, "None.", `${file}: emptyLabel should be localized`);
    }
  }
});
