/** @vitest-environment jsdom */

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, extname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, test } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "../../../..");
const css = readFileSync(join(repoRoot, "packages/ui/src/native-interactions.css"), "utf8");
const themeCss = readFileSync(join(repoRoot, "packages/ui/src/theme.css"), "utf8");
const floatingActionButtonCss = readFileSync(
  join(repoRoot, "packages/ui/src/rendering/floating-action-button.css"),
  "utf8",
);
const mermaidCss = readFileSync(
  join(repoRoot, "packages/ui/src/rendering/markdown-mermaid.css"),
  "utf8",
);
const desktopChrome = readFileSync(join(repoRoot, "apps/web/src/lib/desktop-chrome.ts"), "utf8");
const sharedChrome = readFileSync(join(repoRoot, "packages/ui/src/chrome.ts"), "utf8");

function collectSourceFiles(directory) {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const entryPath = join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectSourceFiles(entryPath));
    } else if (entry.isFile() && [".ts", ".tsx", ".css"].includes(extname(entry.name))) {
      files.push(entryPath);
    }
  }
  return files;
}

beforeEach(() => {
  document.documentElement.className = "";
  document.head.innerHTML = `<style>${css}</style><style>
    .cursor-pointer, .enabled\\:cursor-pointer:enabled { cursor: pointer; }
    .cursor-text { cursor: text; }
    .cursor-grab { cursor: grab; }
    .cursor-col-resize { cursor: col-resize; }
  </style>`;
});
afterEach(() => {
  document.body.innerHTML = "";
  document.head.innerHTML = "";
  document.documentElement.className = "";
});

test("pointer utilities and links follow off/on/off without recreating controls", () => {
  document.body.innerHTML = `
    <button class="cursor-pointer">Action</button>
    <button class="enabled:cursor-pointer">Variant</button>
    <a href="https://example.test">Link</a>
    <div role="menuitem" data-disabled="false" class="cursor-pointer">Menu</div>`;
  const controls = [...document.body.children];
  for (const enabled of [false, true, false]) {
    document.documentElement.classList.toggle("spirit-clickable-pointer", enabled);
    for (const control of controls) {
      assert.equal(getComputedStyle(control).cursor, enabled ? "pointer" : "default");
    }
    assert.equal(document.body.firstElementChild, controls[0]);
  }
});

test("disabled controls keep the default cursor and drag/resize cursors stay intact", () => {
  document.body.innerHTML = `
    <button disabled class="cursor-pointer">Disabled</button>
    <div class="cursor-text"><button disabled class="cursor-pointer">Composer Send</button></div>
    <input disabled class="cursor-text" />
    <textarea disabled class="cursor-text"></textarea>
    <select disabled class="cursor-pointer"></select>
    <div role="menuitem" data-disabled class="cursor-pointer">Disabled Item</div>
    <div role="button" aria-disabled="true" class="cursor-pointer">Disabled Role</div>
    <button class="cursor-grab">Drag</button>
    <div role="separator" class="cursor-col-resize">Resize</div>`;
  const disabledControls = [
    document.body.children[0],
    document.body.children[1].firstElementChild,
    document.body.children[2],
    document.body.children[3],
    document.body.children[4],
    document.body.children[5],
    document.body.children[6],
  ];
  for (const enabled of [false, true]) {
    document.documentElement.classList.toggle("spirit-clickable-pointer", enabled);
    for (const control of disabledControls) {
      assert.equal(getComputedStyle(control).cursor, "default");
    }
    assert.equal(getComputedStyle(document.body.children[7]).cursor, "grab");
    assert.equal(getComputedStyle(document.body.children[8]).cursor, "col-resize");
  }
});

test("chrome is unselectable while editable fields and explicit content remain selectable", () => {
  document.body.innerHTML = `
    <p>Interface Copy</p><input /><textarea></textarea><select></select>
    <div contenteditable="true">Editable</div>
    <p data-spirit-selectable="text">Copyable Value</p>
    <div data-spirit-markdown-root>Body</div>
    <code class="unified-diff-code">Diff</code>`;
  assert.equal(getComputedStyle(document.documentElement).userSelect, "none");
  for (const content of [...document.body.children].slice(1)) {
    assert.equal(getComputedStyle(content).userSelect, "text");
  }
});

test("pointer hover utilities exclude keyboard focus and disabled controls", () => {
  assert.match(
    themeCss,
    /@custom-variant hover \(&:not\(:focus-visible\):where\(:not\(:disabled\):not\(\[aria-disabled="true"\]\):not\(\[data-disabled\]:not\(\[data-disabled="false"\]\)\)\):hover\);/,
  );
  assert.doesNotMatch(floatingActionButtonCss, /\.spirit-floating-action-button:hover\s*\{/);
  assert.match(floatingActionButtonCss, /\.spirit-floating-action-button:hover:not\(:disabled\)/);
  assert.match(
    floatingActionButtonCss,
    /\.spirit-floating-action-button:disabled\s*\{[^}]*cursor:\s*default/,
  );
  assert.match(mermaidCss, />\s*button:disabled\s*\{[^}]*cursor:\s*default/);
});

test("ui and web sources do not use not-allowed cursors on disabled controls", () => {
  const violations = [];
  for (const sourceRoot of [join(repoRoot, "packages/ui/src"), join(repoRoot, "apps/web/src")]) {
    for (const filePath of collectSourceFiles(sourceRoot)) {
      const content = readFileSync(filePath, "utf8");
      if (/cursor-not-allowed|cursor:\s*not-allowed/.test(content)) {
        violations.push(relative(repoRoot, filePath));
      }
    }
  }
  assert.deepEqual(violations, []);
});

test("composer and outline triggers use rings without focus background washes", () => {
  assert.doesNotMatch(desktopChrome, /focus-visible:bg-canvas-hover/);
  assert.doesNotMatch(desktopChrome, /focus-visible:bg-outline-fill/);
  assert.doesNotMatch(sharedChrome, /focus-visible:bg-outline-fill/);
  assert.doesNotMatch(desktopChrome, /data-\[pointer-hover\]:bg-canvas-hover/);
});
