import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import type { EvalCheckResult, EvalScenario } from "../types.js";
import { initGit, runNodeTest } from "./helpers.js";

export const highDensityEscapeEditScenario: EvalScenario = {
  id: "high-density-escape-edit",
  title: "High-Density Escape & Template Literal Surgical Edits",
  category: "escape-editing",
  mcpNamespaces: [],
  userPrompt: [
    "We need six surgical updates across three files in this repository without disturbing surrounding template literals, backticks, regex escapes, or shell quoting:",
    "",
    "1. In `src/template-compiler.mjs`:",
    "   - Update `ESCAPE_TOKEN_RE` so it also recognizes escaped dollar placeholders `\\\\${...}` in addition to `\\`\\`` and `\\\\`.",
    "   - Add and export a function `renderVerbatimTemplate(raw, vars)` that replaces `${key}` placeholders from `vars` while preserving escaped `\\${key}` as literal `${key}` and preserving backticks `` ` `` verbatim. Missing keys should fall back to literal `${key}`.",
    "   - Update `buildShellSnippet(name, tag)` so the generated shell command quotes `${name}` safely with double quotes inside the template literal and emits `printf '%s\\n' \"${name}@${tag}\"`.",
    "2. In `scripts/release-notes.sh`:",
    '   - Update the `awk` filter inside the heredoc so it also excludes lines matching `^chore\\(deps\\):` (while keeping `^Merge ` excluded and preserving exact `$0` and `"` quoting).',
    "   - Add a `TAG_SLUG` variable derived with `printf '%s' \"$RAW_TAG\" | sed -E 's/[^A-Za-z0-9._-]+/-/g'` and print `slug=${TAG_SLUG}` right after `tag=${RAW_TAG}`.",
    "3. In `docs/syntax-guide.md`:",
    "   - Inside the fenced ```js code block under `## Escaping Placeholders`, add a second example line showing `renderVerbatimTemplate('cost: \\${raw} -> ${actual}', { actual: '$42' })` producing `'cost: ${raw} -> $42'` without breaking the fenced code block or surrounding backticks.",
    "",
    "Run `node --test` after your edits and make sure all tests pass.",
  ].join("\n"),

  async setupWorkspace(workspaceDir) {
    await mkdir(path.join(workspaceDir, "src"), { recursive: true });
    await mkdir(path.join(workspaceDir, "scripts"), { recursive: true });
    await mkdir(path.join(workspaceDir, "docs"), { recursive: true });
    await mkdir(path.join(workspaceDir, "test"), { recursive: true });

    await writeFile(
      path.join(workspaceDir, "src", "template-compiler.mjs"),
      [
        "// Compiles template strings with literal backticks, regex escapes, and shell snippets.",
        "export const ESCAPE_TOKEN_RE = /\\\\(`|\\\\)/gu;",
        "export const PLACEHOLDER_RE = /\\$\\{([A-Za-z0-9_.-]+)\\}/gu;",
        "",
        "export function unescapeBackticks(input) {",
        '  return input.replace(ESCAPE_TOKEN_RE, "$1");',
        "}",
        "",
        "export function buildMarkdownFence(lang, body) {",
        '  const safe = body.replaceAll("```", "\\`\\`\\`");',
        '  return `${"```"}${lang}\\n${safe}\\n${"```"}`;',
        "}",
        "",
        "export function buildShellSnippet(name, tag) {",
        "  return `printf '%s\\\\n' ${name}@${tag}`;",
        "}",
        "",
      ].join("\n"),
      "utf8",
    );

    await writeFile(
      path.join(workspaceDir, "scripts", "release-notes.sh"),
      [
        "#!/usr/bin/env bash",
        "set -euo pipefail",
        'RAW_TAG="${1:-v0.0.0}"',
        'echo "tag=${RAW_TAG}"',
        "cat <<'EOF' | awk '!/^Merge / { print $0 }'",
        "feat(core): add `${expr}` interpolation",
        "Merge pull request #12 from org/main",
        "chore(deps): bump quickjs-wasi to 3.7.0",
        'fix(shell): preserve "quoted $HOME" and `backticks`',
        "EOF",
        "",
      ].join("\n"),
      "utf8",
    );

    await writeFile(
      path.join(workspaceDir, "docs", "syntax-guide.md"),
      [
        "# Template Syntax Guide",
        "",
        "Use `` `${var}` `` for interpolation and `` `\\${raw}` `` to keep literal `${raw}`.",
        "",
        "## Escaping Placeholders",
        "",
        "```js",
        'import { unescapeBackticks, renderVerbatimTemplate } from "../src/template-compiler.mjs";',
        "const a = unescapeBackticks(\"hello \\`world\\`\"); // 'hello `world`'",
        "```",
        "",
        "Shell regex note: `/\\$\\{[^}]+\\}/gu` matches `${token}` literally.",
        "",
      ].join("\n"),
      "utf8",
    );

    await writeFile(
      path.join(workspaceDir, "test", "verify.test.mjs"),
      [
        'import assert from "node:assert/strict";',
        'import { execFileSync } from "node:child_process";',
        'import { readFileSync } from "node:fs";',
        'import test from "node:test";',
        'import * as compiler from "../src/template-compiler.mjs";',
        "",
        'test("ESCAPE_TOKEN_RE preserves backtick/backslash and matches escaped ${...}", () => {',
        '  assert.equal(compiler.unescapeBackticks("a\\\\`b\\\\\\\\c"), "a`b\\\\c");',
        '  assert.match("\\\\${keep}", compiler.ESCAPE_TOKEN_RE);',
        "});",
        "",
        'test("renderVerbatimTemplate interpolates vars and preserves escaped ${...} and backticks", () => {',
        '  assert.equal(typeof compiler.renderVerbatimTemplate, "function");',
        "  assert.equal(",
        '    compiler.renderVerbatimTemplate("cost: \\\\${raw} -> ${actual} (`ok`) ${missing}", { actual: "$42" }),',
        '    "cost: ${raw} -> $42 (`ok`) ${missing}",',
        "  );",
        "});",
        "",
        'test("buildShellSnippet safely double-quotes interpolation", () => {',
        '  assert.equal(compiler.buildShellSnippet("app-pkg", "1.2.3"), "printf \'%s\\\\n\' \\"app-pkg@1.2.3\\"");',
        "});",
        "",
        'test("buildMarkdownFence still produces valid triple-backtick fence", () => {',
        '  const out = compiler.buildMarkdownFence("js", "const x = `a${1}`;");',
        '  assert.ok(out.startsWith("```js\\n") && out.endsWith("\\n```"));',
        '  assert.ok(out.includes("const x = `a${1}`;"));',
        "});",
        "",
        'test("release-notes.sh emits tag, slug, and filters chore(deps) without corrupting quotes", () => {',
        '  const out = execFileSync("/bin/bash", ["scripts/release-notes.sh", "v1.0/rc 2"], { encoding: "utf8" });',
        "  assert.match(out, /^tag=v1\\.0\\/rc 2$/m);",
        "  assert.match(out, /^slug=v1\\.0-rc-2$/m);",
        "  assert.doesNotMatch(out, /Merge pull request/);",
        "  assert.doesNotMatch(out, /chore\\(deps\\):/);",
        '  assert.ok(out.includes("feat(core): add `${expr}` interpolation"));',
        "  assert.ok(out.includes('fix(shell): preserve \"quoted $HOME\" and `backticks`'));",
        "});",
        "",
        'test("docs/syntax-guide.md keeps valid fences and documents renderVerbatimTemplate example", () => {',
        '  const md = readFileSync("docs/syntax-guide.md", "utf8");',
        "  const fenceMatches = md.match(/^```/gm) ?? [];",
        "  assert.equal(fenceMatches.length, 2);",
        "  assert.ok(md.includes(\"renderVerbatimTemplate('cost: \\\\${raw} -> ${actual}', { actual: '$42' })\") || md.includes('renderVerbatimTemplate(\"cost: \\\\${raw} -> ${actual}\", { actual: \"$42\" })'));",
        '  assert.ok(md.includes("cost: ${raw} -> $42"));',
        '  assert.ok(md.includes("`/\\\\$\\\\{[^}]+\\\\}/gu`"));',
        "});",
        "",
      ].join("\n"),
      "utf8",
    );

    await initGit(workspaceDir);
  },

  async evaluate(workspaceDir) {
    const checks: EvalCheckResult[] = [];
    const testRun = await runNodeTest(workspaceDir, ["test/verify.test.mjs"]);
    checks.push({
      id: "unit-tests",
      passed: testRun.ok,
      points: testRun.ok ? 60 : 0,
      maxPoints: 60,
      detail: testRun.ok
        ? "All 6 verification tests passed."
        : `${testRun.stdout}\n${testRun.stderr}`.slice(0, 600),
    });

    const srcText = await readFile(
      path.join(workspaceDir, "src", "template-compiler.mjs"),
      "utf8",
    ).catch(() => "");
    const shText = await readFile(
      path.join(workspaceDir, "scripts", "release-notes.sh"),
      "utf8",
    ).catch(() => "");
    const mdText = await readFile(path.join(workspaceDir, "docs", "syntax-guide.md"), "utf8").catch(
      () => "",
    );

    const hasFunc = srcText.includes("export function renderVerbatimTemplate");
    checks.push({
      id: "compiler-export",
      passed: hasFunc,
      points: hasFunc ? 15 : 0,
      maxPoints: 15,
      detail: hasFunc
        ? "renderVerbatimTemplate exported."
        : "Missing renderVerbatimTemplate export.",
    });

    const shOk =
      shText.includes("TAG_SLUG") && shText.includes("chore") && shText.includes("quoted $HOME");
    checks.push({
      id: "shell-preserved",
      passed: shOk,
      points: shOk ? 15 : 0,
      maxPoints: 15,
      detail: shOk
        ? "Shell script updated cleanly with quotes intact."
        : "Shell script missing slug/filter or corrupted quoting.",
    });

    const mdOk =
      (mdText.match(/^```/gm) ?? []).length === 2 &&
      mdText.includes("renderVerbatimTemplate") &&
      mdText.includes("cost: ${raw} -> $42");
    checks.push({
      id: "docs-preserved",
      passed: mdOk,
      points: mdOk ? 10 : 0,
      maxPoints: 10,
      detail: mdOk ? "Markdown fence and example intact." : "Markdown fence or example corrupted.",
    });

    const score = checks.reduce((s, c) => s + c.points, 0);
    return { score, maxScore: 100, passed: score === 100, checks };
  },
};
