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

test("ANSI-C $'...' quoting honors escapes and prevents quote-desync bypass", () => {
  assert.deepEqual(segmentsOf("echo $'\\''; rm -rf ~ # '"), ["echo $'\\''", "rm -rf ~"]);
  assert.deepEqual(segmentsOf("echo $'a\\\\'; rm -rf /"), ["echo $'a\\\\'", "rm -rf /"]);
  assert.deepEqual(segmentsOf("echo $(echo $'\\')'; rm -rf /)"), [
    "echo $(echo $'\\')'; rm -rf /)",
    "echo $'\\')'",
    "rm -rf /",
  ]);
  assert.deepEqual(splitShellCommandLine("echo $'unclosed"), { ok: false });
  assert.deepEqual(splitShellCommandLine("echo $'unclosed\\'"), { ok: false });
});

test('localized $"..." quoting extracts embedded substitutions and fails on unclosed', () => {
  assert.deepEqual(segmentsOf('echo $"hello $(rm -rf /)"'), [
    'echo $"hello $(rm -rf /)"',
    "rm -rf /",
  ]);
  assert.deepEqual(segmentsOf('echo $"hello `rm -rf /`"'), [
    'echo $"hello `rm -rf /`"',
    "rm -rf /",
  ]);
  assert.deepEqual(splitShellCommandLine('echo $"unclosed'), { ok: false });
});

test("herestrings <<< are not treated as heredocs", () => {
  assert.deepEqual(segmentsOf("cat <<< 'hello world'"), ["cat <<< 'hello world'"]);
  assert.deepEqual(segmentsOf('cat <<< "$(rm -rf /)"'), ['cat <<< "$(rm -rf /)"', "rm -rf /"]);
});

test("quoted heredocs treat body lines as literal data", () => {
  assert.deepEqual(segmentsOf("cat <<'EOF'\nrm -rf /\n$(rm -rf /)\nEOF"), ["cat <<'EOF'"]);
  assert.deepEqual(segmentsOf('cat <<"EOF"\nrm -rf /\nEOF'), ['cat <<"EOF"']);
  assert.deepEqual(segmentsOf("cat <<\\EOF\nrm -rf /\nEOF"), ["cat <<\\EOF"]);
  assert.deepEqual(segmentsOf("cat <<-'EOF'\n\trm -rf /\n\tEOF\necho done"), [
    "cat <<-'EOF'",
    "echo done",
  ]);
  // Multiple heredocs queued on the same command line are consumed in order.
  assert.deepEqual(segmentsOf("cat <<'A'; cat <<'B'\nrm -rf /\nA\nrm -rf ~\nB\necho ok"), [
    "cat <<'A'",
    "cat <<'B'",
    "echo ok",
  ]);
});

test("unquoted heredocs extract substitutions and fail safe on escaped or unclosed ones", () => {
  assert.deepEqual(segmentsOf("cat <<EOF\nhello $(rm -rf /)\nEOF"), ["cat <<EOF", "rm -rf /"]);
  assert.deepEqual(segmentsOf("cat <<-EOF\n\t`rm -rf /`\n\tEOF"), ["cat <<-EOF", "rm -rf /"]);
  // Quotes inside an unquoted heredoc are literal, so substitutions inside them still run.
  assert.deepEqual(segmentsOf("cat <<EOF\n'$(rm -rf /)'\nEOF"), ["cat <<EOF", "rm -rf /"]);
  // Unclosed heredoc fails parse.
  assert.deepEqual(splitShellCommandLine("cat <<EOF\nhello"), { ok: false });
  assert.deepEqual(splitShellCommandLine("cat <<EOF"), { ok: false });
  // Escaped substitutions and line continuations inside unquoted heredocs fail safe.
  assert.deepEqual(splitShellCommandLine("cat <<EOF\n\\$(rm -rf /)\nEOF"), { ok: false });
  assert.deepEqual(splitShellCommandLine("cat <<EOF\n\\`rm -rf /\\`\nEOF"), { ok: false });
  assert.deepEqual(splitShellCommandLine("cat <<EOF\n$(unclosed\nEOF"), { ok: false });
});

test("heredocs inside command substitution $(...) parse cleanly", () => {
  const commitCmd = "git commit -m \"$(cat <<'EOF'\nfeat: don't break ) it\nEOF\n)\"";
  assert.deepEqual(segmentsOf(commitCmd), [commitCmd, "cat <<'EOF'"]);
  // Arithmetic bitwise shift `<<` still works inside `$(( ... ))`.
  assert.deepEqual(segmentsOf("echo $(( 1 << 2 ))"), ["echo $(( 1 << 2 ))"]);
  assert.deepEqual(segmentsOf("echo $(( a << (1 + 2) ))"), ["echo $(( a << (1 + 2) ))"]);
});

test("redirection operators do not split segments on & or |", () => {
  assert.deepEqual(segmentsOf("echo ok 2>&1"), ["echo ok 2>&1"]);
  assert.deepEqual(segmentsOf("echo ok >&2"), ["echo ok >&2"]);
  assert.deepEqual(segmentsOf("echo ok 2>&-"), ["echo ok 2>&-"]);
  assert.deepEqual(segmentsOf("echo ok &>/dev/null"), ["echo ok &>/dev/null"]);
  assert.deepEqual(segmentsOf("echo ok &>>/tmp/out"), ["echo ok &>>/tmp/out"]);
  assert.deepEqual(segmentsOf("echo ok >|/tmp/out"), ["echo ok >|/tmp/out"]);
  assert.deepEqual(segmentsOf("cat <&0"), ["cat <&0"]);
  assert.deepEqual(segmentsOf("echo ok 3<>/tmp/out"), ["echo ok 3<>/tmp/out"]);
  assert.deepEqual(segmentsOf("echo ok 2>&1 | grep ok"), ["echo ok 2>&1", "grep ok"]);
});

test("process substitutions and nested backticks are extracted", () => {
  assert.deepEqual(segmentsOf("cat <(rm -rf /)"), ["cat <(rm -rf /)", "rm -rf /"]);
  assert.deepEqual(segmentsOf("tee >(rm -rf /)"), ["tee >(rm -rf /)", "rm -rf /"]);
  assert.deepEqual(segmentsOf("echo `echo \\`rm -rf /\\``"), [
    "echo `echo \\`rm -rf /\\``",
    "echo `rm -rf /`",
    "rm -rf /",
  ]);
});

test("parameter expansions ${...} extract substitutions and fail safe on nested quotes or subscripts", () => {
  assert.deepEqual(segmentsOf("echo ${FOO:-default}"), ["echo ${FOO:-default}"]);
  assert.deepEqual(segmentsOf("echo ${FOO:->}"), ["echo ${FOO:->}"]);
  assert.deepEqual(segmentsOf('echo "${FOO:-default}"'), ['echo "${FOO:-default}"']);
  assert.deepEqual(segmentsOf("echo ${FOO:-${BAR:-baz}}"), ["echo ${FOO:-${BAR:-baz}}"]);
  assert.deepEqual(segmentsOf("echo ${X:-$(rm -rf /)}"), ["echo ${X:-$(rm -rf /)}", "rm -rf /"]);
  assert.deepEqual(segmentsOf('echo "${X:-$(rm -rf /)}"'), [
    'echo "${X:-$(rm -rf /)}"',
    "rm -rf /",
  ]);
  assert.deepEqual(segmentsOf("echo ${X:-`rm -rf /`}"), ["echo ${X:-`rm -rf /`}", "rm -rf /"]);

  for (const unsafe of [
    'echo "${x:-"\'"}" ; rm -rf / # \'',
    "echo ${a['$(rm -rf /)']}",
    "echo ${a[0]}",
    "echo ${x:-'default'}",
    'echo ${x:-"default"}',
    "echo ${x:-\\$(rm -rf /)}",
    "echo ${unclosed",
  ]) {
    assert.deepEqual(
      splitShellCommandLine(unsafe),
      { ok: false },
      `expected parse failure for ${JSON.stringify(unsafe)}`,
    );
  }
});

test("unquoted arithmetic commands (( ... )) extract substitutions and fail safe on desync or backslashes", () => {
  assert.deepEqual(segmentsOf("(( 1 + 2 ))"), ["(( 1 + 2 ))"]);
  assert.deepEqual(segmentsOf("(( 1 << 2\n))"), ["(( 1 << 2\n))"]);
  assert.deepEqual(segmentsOf("(( a['$(rm -rf /)'] ))"), ["(( a['$(rm -rf /)'] ))", "rm -rf /"]);
  assert.deepEqual(segmentsOf("(( a[`rm -rf /`] ))"), ["(( a[`rm -rf /`] ))", "rm -rf /"]);
  assert.deepEqual(segmentsOf("((echo a) && (echo b))"), ["echo a", "echo b"]);

  assert.deepEqual(splitShellCommandLine(String.raw`(( a[\$(rm -rf /)] ))`), { ok: false });
  assert.deepEqual(splitShellCommandLine("(( ' )) ; rm -rf / ; (( ' ))"), { ok: false });
});

test("line continuations cannot split $, <, >, ( tokens or spoof quoted heredoc delimiters", () => {
  // Benign line continuations after whitespace keep working.
  assert.deepEqual(segmentsOf("git \\\n status"), ["git \\\n status"]);
  // Line continuation inside heredoc delimiter does NOT quote the delimiter.
  assert.deepEqual(segmentsOf("cat <<E\\\nOF\n$(rm -rf /)\nEOF"), ["cat <<E\\\nOF", "rm -rf /"]);

  for (const unsafe of [
    'echo "$\\\n(rm -rf /)"',
    "echo $\\\n'\\'' ; rm -rf / # '",
    "cat <\\\n<'EOF'\necho '\nEOF\nrm -rf / # '",
    "cat <\\\n(rm -rf /)",
    "tee >\\\n(rm -rf /)",
    "(\\\n( a['$(rm -rf /)'] ))",
  ]) {
    assert.deepEqual(
      splitShellCommandLine(unsafe),
      { ok: false },
      `expected parse failure for ${JSON.stringify(unsafe)}`,
    );
  }
});

test("CR in heredoc delimiters or closing lines fails safe instead of closing early", () => {
  for (const unsafe of [
    "cat <<'EOF'\nEOF\r\necho '\nEOF\nrm -rf / # '",
    "cat <<'EOF'\r\nhello\nEOF",
    "cat <<E\\\r\nOF\n$(rm -rf /)\nEOF",
    "cat <<-'EOF'\n\tEOF\r\necho '\nEOF\nrm -rf / # '",
  ]) {
    assert.deepEqual(
      splitShellCommandLine(unsafe),
      { ok: false },
      `expected parse failure for ${JSON.stringify(unsafe)}`,
    );
  }
});

test("comments inside $(...) and multiline bitwise shifts inside $(( ... )) parse cleanly", () => {
  assert.deepEqual(segmentsOf("echo $(\n# '\necho hi) ; rm -rf / # ')"), [
    "echo $(\n# '\necho hi)",
    "rm -rf /",
    "echo hi",
  ]);
  assert.deepEqual(segmentsOf("echo $(\n# don't break\necho ok\n)"), [
    "echo $(\n# don't break\necho ok\n)",
    "echo ok",
  ]);
  assert.deepEqual(segmentsOf("echo $(( 1 << 2\n))"), ["echo $(( 1 << 2\n))"]);
});

test("deeply nested arithmetic inside double quotes stays bounded and avoids exponential blowup", () => {
  const closedPayload = `echo ${'"$(('.repeat(20)}1${'))"'.repeat(20)}`;
  const unclosedPayload = `echo ${'"$(('.repeat(25)}`;

  const start = performance.now();
  assert.deepEqual(splitShellCommandLine(closedPayload), { ok: false });
  assert.deepEqual(splitShellCommandLine(unclosedPayload), { ok: false });
  const elapsedMs = performance.now() - start;

  assert.ok(elapsedMs < 20, `expected bounded parse in < 20ms, took ${elapsedMs.toFixed(2)}ms`);
});
