import assert from "node:assert/strict";
import { describe, test } from "vitest";

import { analyzeSimpleCommand, tokenizeSimpleCommand } from "./shell-canonicalize.js";
import {
  findBacktickEnd,
  findParameterExpansionEnd,
  MAX_SHELL_PARSE_DEPTH,
  splitShellCommandLine,
} from "./shell-split.js";

describe("shell-split and shell-canonicalize shared span scanners", () => {
  test("findParameterExpansionEnd agrees with splitShellCommandLine on nested spans and fail-closed syntax", () => {
    const valid = "${FOO:-${BAR:-$(echo ok)}}";
    assert.equal(findParameterExpansionEnd(valid, 0), valid.length);
    assert.equal(splitShellCommandLine(`echo ${valid}`).ok, true);
    assert.equal(analyzeSimpleCommand(`echo ${valid}`).ok, true);

    const withBacktick = "${FOO:-`echo hi`}";
    assert.equal(findParameterExpansionEnd(withBacktick, 0), withBacktick.length);
    assert.equal(splitShellCommandLine(`echo ${withBacktick}`).ok, true);
    assert.equal(analyzeSimpleCommand(`echo ${withBacktick}`).ok, true);

    // Array subscripts, quotes, and backslashes inside ${...} must fail closed in both stages.
    for (const unsafe of ["${a[0]}", '${a:-"x"}', "${a:-'x'}", "${a:-\\x}", "${UNCLOSED"]) {
      assert.equal(findParameterExpansionEnd(unsafe, 0), -1, `expected -1 for ${unsafe}`);
      assert.equal(
        splitShellCommandLine(`echo ${unsafe}`).ok,
        false,
        `split should reject ${unsafe}`,
      );
      assert.equal(
        analyzeSimpleCommand(`echo ${unsafe}`).ok,
        false,
        `canonicalize should reject ${unsafe}`,
      );
    }
  });

  test("findBacktickEnd agrees with splitShellCommandLine on escaped and unclosed backticks", () => {
    const escaped = String.raw`\`inner\``;
    const span = `\`echo ${escaped}\``;
    assert.equal(findBacktickEnd(span, 0), span.length);
    assert.equal(splitShellCommandLine(`echo ${span}`).ok, true);
    assert.equal(analyzeSimpleCommand(`echo ${span}`).ok, true);

    assert.equal(findBacktickEnd("`unclosed", 0), -1);
    assert.equal(findBacktickEnd("`dangling\\", 0), -1);
    assert.equal(analyzeSimpleCommand("echo `unclosed").ok, false);
  });

  test("nested parameter expansions respect the shared MAX_SHELL_PARSE_DEPTH limit", () => {
    const tooDeep =
      "${a:-".repeat(MAX_SHELL_PARSE_DEPTH + 2) + "x" + "}".repeat(MAX_SHELL_PARSE_DEPTH + 2);
    assert.equal(findParameterExpansionEnd(tooDeep, 0), -1);
    assert.equal(splitShellCommandLine(`echo ${tooDeep}`).ok, false);
    assert.equal(analyzeSimpleCommand(`echo ${tooDeep}`).ok, false);
  });
});

describe("tokenizeSimpleCommand", () => {
  test("splits words, unquotes strings, and separates file redirection targets from fd redirections", () => {
    const result = tokenizeSimpleCommand(
      'FOO=1 cat "packages/a/file.txt" 2>&1 >packages/b/out.log < packages/c/in.txt',
    );
    assert.equal(result.ok, true);
    assert.deepEqual(
      result.words.map((w) => w.value),
      ["FOO=1", "cat", "packages/a/file.txt"],
    );
    assert.deepEqual(
      result.redirectionTargets.map((w) => w.value),
      ["packages/b/out.log", "packages/c/in.txt"],
    );
    assert.equal(result.hasUnsafeOutputRedirection, true);
  });

  test("does not treat heredoc delimiters or fd-duplications as file redirection targets", () => {
    const result = tokenizeSimpleCommand("cat <<EOF 2>&1 >/dev/null");
    assert.equal(result.ok, true);
    assert.deepEqual(
      result.words.map((w) => w.value),
      ["cat"],
    );
    assert.deepEqual(
      result.redirectionTargets.map((w) => w.value),
      ["/dev/null"],
    );
    assert.equal(result.hasUnsafeOutputRedirection, false);
  });
});

describe("analyzeSimpleCommand", () => {
  test("strips env prefixes and unwraps wrappers while preserving every stage", () => {
    const analysis = analyzeSimpleCommand("FOO=1 env -u BAR sudo -u root /usr/bin/rm -rf /tmp/x");
    assert.equal(analysis.ok, true);
    assert.equal(analysis.stages.length, 3);
    assert.ok(
      analysis.stages[0]!.canonicalForms.includes("env -u BAR sudo -u root /usr/bin/rm -rf /tmp/x"),
    );
    assert.ok(analysis.stages[1]!.canonicalForms.includes("sudo -u root /usr/bin/rm -rf /tmp/x"));
    assert.ok(analysis.stages[2]!.canonicalForms.includes("/usr/bin/rm -rf /tmp/x"));
    assert.ok(analysis.stages[2]!.canonicalForms.includes("rm -rf /tmp/x"));
  });

  test("extracts nested targets from shell -c, eval, xargs, and find -exec", () => {
    const shC = analyzeSimpleCommand("sh -c 'rm -rf /tmp/a'");
    assert.equal(shC.ok, true);
    assert.deepEqual(shC.nestedTargets, [{ script: "rm -rf /tmp/a", posixSubshell: true }]);

    const evalCmd = analyzeSimpleCommand("eval 'echo ok'");
    assert.equal(evalCmd.ok, true);
    assert.deepEqual(evalCmd.nestedTargets, [{ script: "echo ok" }]);

    const xargsCmd = analyzeSimpleCommand("xargs -n1 rm -f");
    assert.equal(xargsCmd.ok, true);
    assert.deepEqual(xargsCmd.nestedTargets, [{ script: "rm -f" }]);

    const findExec = analyzeSimpleCommand("find . -name '*.tmp' -exec rm -f {} \\;");
    assert.equal(findExec.ok, true);
    assert.deepEqual(findExec.nestedTargets, [{ script: "rm -f {}" }]);
  });

  test("decodes ANSI-C escapes and flags unsafe output redirections with forceNoAllow", () => {
    const ansiC = analyzeSimpleCommand("$'\\x72\\x6d' -rf /");
    assert.equal(ansiC.ok, true);
    assert.ok(ansiC.stages[0]!.canonicalForms.includes("rm -rf /"));

    const redir = analyzeSimpleCommand("echo hello > /etc/hosts");
    assert.equal(redir.ok, true);
    assert.equal(redir.forceNoAllow, true);

    const safeRedir = analyzeSimpleCommand("echo hello > /dev/null 2>&1");
    assert.equal(safeRedir.ok, true);
    assert.equal(safeRedir.forceNoAllow, false);
  });

  test("enforces MAX_SHELL_PARSE_DEPTH on deeply nested wrapper chains", () => {
    const deepWrappers = `${"env ".repeat(MAX_SHELL_PARSE_DEPTH + 2)}echo hi`;
    const analysis = analyzeSimpleCommand(deepWrappers);
    assert.equal(analysis.ok, true);
    assert.equal(analysis.forceNoAllow, true);
  });
});
