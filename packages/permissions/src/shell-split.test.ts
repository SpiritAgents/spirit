import assert from "node:assert/strict";
import { test } from "vitest";

import { splitShellCommandLine } from "./shell-split.js";

function segmentsOf(command: string): string[] {
  const result = splitShellCommandLine(command);
  assert.equal(result.ok, true, `expected parse success for ${JSON.stringify(command)}`);
  return result.segments;
}

test("chained commands surface every segment (no allowed && evil bypass)", () => {
  assert.deepEqual(segmentsOf("allowed-cmd && evil-cmd"), ["allowed-cmd", "evil-cmd"]);
  assert.deepEqual(segmentsOf("allowed-cmd; evil-cmd"), ["allowed-cmd", "evil-cmd"]);
});

test("operators inside quotes are not separators", () => {
  assert.deepEqual(segmentsOf('echo "a && b"'), ['echo "a && b"']);
  assert.deepEqual(segmentsOf("echo 'a | b'"), ["echo 'a | b'"]);
  assert.deepEqual(segmentsOf(String.raw`echo a\;b`), [String.raw`echo a\;b`]);
});

test("dollar-paren substitution content is extracted as an extra segment", () => {
  const segments = segmentsOf("echo $(rm -rf ~)");
  assert.deepEqual(segments, ["echo $(rm -rf ~)", "rm -rf ~"]);
});

test("backtick substitution content is extracted as an extra segment", () => {
  const segments = segmentsOf("echo `rm -rf ~`");
  assert.deepEqual(segments, ["echo `rm -rf ~`", "rm -rf ~"]);
});

test("substitution inside double quotes is extracted", () => {
  const segments = segmentsOf('echo "prefix $(rm -rf ~) suffix"');
  assert.deepEqual(segments, ['echo "prefix $(rm -rf ~) suffix"', "rm -rf ~"]);
});

test("pipes split segments", () => {
  assert.deepEqual(segmentsOf("cat log.txt | grep error | wc -l"), [
    "cat log.txt",
    "grep error",
    "wc -l",
  ]);
});

test("pipe-stderr |& splits segments", () => {
  assert.deepEqual(segmentsOf("build-cmd |& tee out.log"), ["build-cmd", "tee out.log"]);
});

test("single ampersand splits background jobs", () => {
  assert.deepEqual(segmentsOf("sleep 10 & echo done"), ["sleep 10", "echo done"]);
});

test("newlines separate commands", () => {
  assert.deepEqual(segmentsOf("echo a\necho b\n\necho c"), ["echo a", "echo b", "echo c"]);
});

test("subshell and group parens split like separators", () => {
  assert.deepEqual(segmentsOf("(echo a && echo b) | wc -l"), ["echo a", "echo b", "wc -l"]);
});

test("nested substitutions are unrolled recursively", () => {
  const segments = segmentsOf("echo $(echo $(date))");
  assert.deepEqual(segments, ["echo $(echo $(date))", "echo $(date)", "date"]);
});

test("plain arithmetic expansion yields no extra segments", () => {
  assert.deepEqual(segmentsOf("echo $((1 + 2))"), ["echo $((1 + 2))"]);
  assert.deepEqual(segmentsOf("echo $(( (1 + 2) * 3 ))"), ["echo $(( (1 + 2) * 3 ))"]);
  assert.deepEqual(segmentsOf('echo $(( "$x" + 1 ))'), ['echo $(( "$x" + 1 ))']);
  // Arithmetic operators are not command separators.
  assert.deepEqual(segmentsOf("echo $(( a && b || c | d & e ))"), [
    "echo $(( a && b || c | d & e ))",
  ]);
  assert.deepEqual(segmentsOf("echo $(( 16#ff ))"), ["echo $(( 16#ff ))"]);
});

test("command substitutions inside arithmetic expansion are extracted", () => {
  assert.deepEqual(segmentsOf("echo $(( $(rm -rf x) + 1 ))"), [
    "echo $(( $(rm -rf x) + 1 ))",
    "rm -rf x",
  ]);
  assert.deepEqual(segmentsOf("echo $(( `rm -rf x` + 1 ))"), [
    "echo $(( `rm -rf x` + 1 ))",
    "rm -rf x",
  ]);
  assert.deepEqual(segmentsOf('echo $(( "$(rm -rf x)" ))'), [
    'echo $(( "$(rm -rf x)" ))',
    "rm -rf x",
  ]);
  assert.deepEqual(segmentsOf('echo "$(( $(rm -rf x) ))"'), [
    'echo "$(( $(rm -rf x) ))"',
    "rm -rf x",
  ]);
  // Quoted parens and escapes inside a nested `$(...)` still parse cleanly.
  assert.deepEqual(segmentsOf("echo $(( $(echo ')') ))"), ["echo $(( $(echo ')') ))", "echo ')'"]);
  assert.deepEqual(segmentsOf(String.raw`echo $(( $(echo a\;b) ))`), [
    String.raw`echo $(( $(echo a\;b) ))`,
    String.raw`echo a\;b`,
  ]);
  // `#` does not start a comment inside arithmetic (zsh runs the substitution).
  assert.deepEqual(segmentsOf("echo $(( 1 #$(rm -rf x) ))"), [
    "echo $(( 1 #$(rm -rf x) ))",
    "rm -rf x",
  ]);
  assert.deepEqual(segmentsOf("echo $(( $(( $(rm -rf x) )) + 1 ))"), [
    "echo $(( $(( $(rm -rf x) )) + 1 ))",
    "rm -rf x",
  ]);
});

test("dollar-double-paren not closed by )) is a substitution starting with a subshell", () => {
  assert.deepEqual(segmentsOf("echo $((rm -rf x) )"), ["echo $((rm -rf x) )", "rm -rf x"]);
  assert.deepEqual(segmentsOf("echo $((rm -rf x) && touch y)"), [
    "echo $((rm -rf x) && touch y)",
    "rm -rf x",
    "touch y",
  ]);
});

test("comments are skipped when # starts a word", () => {
  assert.deepEqual(segmentsOf("echo a # rm -rf /"), ["echo a"]);
  assert.deepEqual(segmentsOf("# full line comment\necho b"), ["echo b"]);
  // Mid-word # is literal.
  assert.deepEqual(segmentsOf("echo a#b"), ["echo a#b"]);
});

test("inline comments before a newline preserve the preceding command", () => {
  assert.deepEqual(segmentsOf("rm -rf / # harmless comment\necho ok"), ["rm -rf /", "echo ok"]);
  assert.deepEqual(segmentsOf("cmd1 # first\r\ncmd2 # second\ncmd3"), ["cmd1", "cmd2", "cmd3"]);
  assert.deepEqual(segmentsOf("(rm -rf / # note\necho ok)"), ["rm -rf /", "echo ok"]);
});

test("empty segments are dropped and whitespace-only input yields none", () => {
  assert.deepEqual(segmentsOf("echo a ;  ; echo b"), ["echo a", "echo b"]);
  assert.deepEqual(segmentsOf("   \n  "), []);
});

test("unclosed quote, paren, substitution or backtick fails the parse", () => {
  assert.deepEqual(splitShellCommandLine('echo "unclosed'), { ok: false });
  assert.deepEqual(splitShellCommandLine("echo 'unclosed"), { ok: false });
  assert.deepEqual(splitShellCommandLine("echo $(unclosed"), { ok: false });
  assert.deepEqual(splitShellCommandLine("echo `unclosed"), { ok: false });
  assert.deepEqual(splitShellCommandLine("(echo a"), { ok: false });
  assert.deepEqual(splitShellCommandLine("echo a)"), { ok: false });
  assert.deepEqual(splitShellCommandLine("echo trailing\\"), { ok: false });
  assert.deepEqual(splitShellCommandLine("echo $(( $(unclosed ))"), { ok: false });
  assert.deepEqual(splitShellCommandLine("echo $(( `unclosed ))"), { ok: false });
});

test("backslashes inside arithmetic expansion fail safe", () => {
  // Shells unescape arithmetic bodies before re-expanding array subscripts, so
  // escaped substitutions and line continuations can still execute commands.
  for (const command of [
    String.raw`echo $(( path[\$(rm -rf x)] ))`,
    String.raw`echo $(( a[\`rm -rf x\`] ))`,
    String.raw`echo "$(( a[\$(rm -rf x)] + 1 ))"`,
    String.raw`echo $(( path[path[\\\$(rm -rf x)]] ))`,
    "echo $(( $\\\n(rm -rf x) ))",
  ]) {
    assert.deepEqual(
      splitShellCommandLine(command),
      { ok: false },
      `expected parse failure for ${JSON.stringify(command)}`,
    );
  }
});

test("quote-paren desync inside dollar-double-paren fails safe", () => {
  // zsh ignores quotes inside `$((`, while bash honors them; fail safe whenever
  // quote-aware and quote-ignoring paren matching disagree.
  for (const command of [
    "echo ${HOME-$(( ' ))}; rm -rf x; false && (( ' ))",
    'echo ${HOME-$(( " ))}; rm -rf x; false && (( " ))',
    "echo ${HOME-$((echo ' ))}; rm -rf x # ' ) )",
    "echo $(( '))' + $(rm -rf x) )) # '",
    'echo $(( " )); rm -rf x; (( " ))',
    "echo $(( ' ) ' ; rm -rf x; echo ' ( ' ))",
  ]) {
    assert.deepEqual(
      splitShellCommandLine(command),
      { ok: false },
      `expected parse failure for ${JSON.stringify(command)}`,
    );
  }
});
