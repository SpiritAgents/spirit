import assert from "node:assert/strict";

import { test } from "vitest";

import {
  deriveWorkspaceDisplayName,
  formatMoveWorkspaceApproval,
  resources,
  resolveSpiritLocale,
} from "./locales.js";

test("approval prompts resolve locale aliases and interpolate workspace names without leaking full paths", () => {
  assert.equal(resolveSpiritLocale("zh_TW"), "zh-Hant-TW");
  assert.equal(resolveSpiritLocale("zh-CN"), "zh-Hans-CN");
  assert.equal(resolveSpiritLocale("en-GB"), "en-US");
  assert.equal(resolveSpiritLocale("pt-PT"), "pt-BR");
  assert.equal(resolveSpiritLocale("unknown"), "en-US");

  for (const locale of Object.keys(resources)) {
    const moveTitle = formatMoveWorkspaceApproval(locale, "Acme", {
      kind: "workspace",
      workspaceRoot: "/repos/alpha",
    });
    assert.ok(moveTitle.includes("Acme"), `${locale} moveTitle missing product.name`);
    assert.ok(moveTitle.includes("alpha"), `${locale} moveTitle missing workspace display name`);
    assert.ok(
      !moveTitle.includes("/repos/alpha"),
      `${locale} moveTitle must display workspace name instead of full path`,
    );
    assert.ok(!moveTitle.includes("{{"), `${locale} moveTitle has unresolved placeholder`);

    const noneTitle = formatMoveWorkspaceApproval(locale, "Acme", { kind: "none" });
    assert.ok(noneTitle.includes("Acme"), `${locale} noneTitle missing product.name`);
    assert.ok(!noneTitle.includes("{{"), `${locale} noneTitle has unresolved placeholder`);
  }
});

test("deriveWorkspaceDisplayName extracts directory names across POSIX, Windows, trailing slashes, and roots", () => {
  assert.equal(deriveWorkspaceDisplayName("/Users/dev/projects/spirit"), "spirit");
  assert.equal(deriveWorkspaceDisplayName("/Users/dev/projects/spirit///"), "spirit");
  assert.equal(deriveWorkspaceDisplayName("  /repos/alpha/  "), "alpha");

  assert.equal(deriveWorkspaceDisplayName("/"), "/");
  assert.equal(deriveWorkspaceDisplayName("///"), "/");

  assert.equal(deriveWorkspaceDisplayName("C:\\Users\\dev\\projects\\spirit"), "spirit");
  assert.equal(deriveWorkspaceDisplayName("C:\\Users\\dev\\projects\\spirit\\\\"), "spirit");
  assert.equal(deriveWorkspaceDisplayName("C:/Users/dev/projects/spirit/"), "spirit");
  assert.equal(deriveWorkspaceDisplayName("\\\\server\\share\\spirit\\"), "spirit");

  assert.equal(deriveWorkspaceDisplayName("C:\\"), "C:/");
  assert.equal(deriveWorkspaceDisplayName("C:/"), "C:/");
  assert.equal(deriveWorkspaceDisplayName("c:\\\\"), "c:/");

  assert.equal(deriveWorkspaceDisplayName("spirit"), "spirit");
  assert.equal(deriveWorkspaceDisplayName("   "), "");
});
