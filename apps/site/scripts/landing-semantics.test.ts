import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const readComponent = (rel: string) =>
  readFileSync(new URL(`../src/components/${rel}`, import.meta.url), "utf8");

test("desktop preview components do not hardcode duplicate panel IDs", () => {
  const threadSidebar = readComponent("thread-sidebar.tsx");
  const workspaceTools = readComponent("workspace-tools-panel.tsx");
  const desktopWindow = readComponent("spirit-desktop-window.tsx");
  const modelsPreview = readComponent("desktop-models-preview.tsx");

  assert.ok(!threadSidebar.includes('id="thread-sidebar-panel"'));
  assert.ok(threadSidebar.includes('data-slot="thread-sidebar-panel"'));
  assert.ok(threadSidebar.includes("useId()"));

  assert.ok(!workspaceTools.includes('id="workspace-tools-panel"'));
  assert.ok(workspaceTools.includes("useId()"));

  assert.ok(desktopWindow.includes("threadSidebarPanelId = useId()"));
  assert.ok(desktopWindow.includes("workspaceToolsPanelId = useId()"));

  assert.ok(!modelsPreview.includes('id="connect-api-key"'));
  assert.ok(modelsPreview.includes("useId()"));
});

test("preview components do not inject document-level h1 or skip heading levels", () => {
  const modelsPreview = readComponent("desktop-models-preview.tsx");
  const browserPreview = readComponent("browser-hero-page-preview.tsx");
  const markdownMessage = readComponent("markdown-message.tsx");
  const trioScaffold = readComponent("landing-trio-scaffold.tsx");
  const gitPreview = readComponent("workspace-git-preview-tab.tsx");

  assert.ok(!/<h1\b/u.test(modelsPreview), "DesktopModelsPreview must not render <h1>");
  assert.ok(!/<h1\b/u.test(browserPreview), "BrowserHeroPagePreview must not render <h1>");
  assert.ok(!/<header\b/u.test(browserPreview), "BrowserHeroPagePreview must not render <header>");
  assert.ok(!/<nav\b/u.test(browserPreview), "BrowserHeroPagePreview must not render <nav>");
  assert.ok(!/<h[1-6]\b/u.test(markdownMessage), "MarkdownMessage preview must not render <h1-h6>");
  assert.ok(!/<h[1-6]\b/u.test(gitPreview), "WorkspaceGitPreviewTab must not render <h1-h6>");
  assert.ok(!/<h3\b/u.test(trioScaffold), "LandingTrioScaffold must not skip h2 to h3");
  assert.ok(/<h2\b/u.test(trioScaffold), "LandingTrioScaffold must render <h2>");
});

test("embedded preview panels do not leak page-level nav/aside landmarks", () => {
  const threadSidebar = readComponent("thread-sidebar.tsx");
  const workspaceTools = readComponent("workspace-tools-panel.tsx");
  const breadcrumb = readComponent("session-chrome-breadcrumb.tsx");
  const nestedHero = readComponent("browser-nested-hero-window.tsx");
  const downloadTrio = readComponent("download-trio-scaffold.tsx");

  assert.ok(!/<aside\b/u.test(threadSidebar), "ThreadSidebar preview must not render <aside>");
  assert.ok(!/<nav\b/u.test(threadSidebar), "ThreadSidebar preview must not render <nav>");
  assert.ok(!/<aside\b/u.test(workspaceTools), "WorkspaceToolsDock preview must not render <aside>");
  assert.ok(breadcrumb.includes("navigationLandmark={false}"));
  assert.ok(nestedHero.includes('aria-hidden="true"') && nestedHero.includes("inert"));
  assert.ok(downloadTrio.includes('aria-hidden="true"') && downloadTrio.includes("inert"));
});
