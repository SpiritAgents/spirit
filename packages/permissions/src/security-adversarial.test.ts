import assert from "node:assert/strict";
import path from "node:path";
import { describe, test } from "vitest";

import type { PermissionDomainRules } from "@spiritagent/config";
import {
  evaluateReadFilePermission,
  evaluateShellPermission,
  matchReadFilePattern,
} from "./evaluate.js";

/**
 * Permissive rule set where everything is allowed EXCEPT `rm -rf *` (deny) and
 * `sudo *` (ask). Every evasion payload targeting `rm -rf` MUST be blocked
 * (never `allow`): statically recoverable payloads MUST return `deny`, while
 * unparseable/dynamic/write-redirection payloads MUST return at least `ask`.
 */
const DENY_RM_RULES: PermissionDomainRules = {
  "*": "allow",
  "rm -rf *": "deny",
};

/**
 * Narrow allow-list representative of a real developer policy. Used to verify
 * that canonicalization/wrapping never grants spurious `allow`, and that every
 * benign developer command succeeds with 0% false positives.
 */
const DEVELOPER_RULES: PermissionDomainRules = {
  "git *": "allow",
  "git push *": "ask",
  "pnpm *": "allow",
  "node *": "allow",
  "echo *": "allow",
  "cat *": "allow",
  "grep *": "allow",
  "ls *": "allow",
  "wc *": "allow",
  "head *": "allow",
  "tail *": "allow",
  "diff *": "allow",
  "find *": "allow",
  "sort *": "allow",
  "uniq *": "allow",
  "command *": "allow",
  "time *": "allow",
  "timeout *": "allow",
  "env *": "allow",
  "sh *": "allow",
  "rm -rf *": "deny",
};

function permuteRules(rules: PermissionDomainRules, seed: number): PermissionDomainRules {
  const entries = Object.entries(rules);
  let state = seed;
  for (let i = entries.length - 1; i > 0; i -= 1) {
    state = (state * 1103515245 + 12345) % 2147483648;
    const j = state % (i + 1);
    [entries[i], entries[j]] = [entries[j]!, entries[i]!];
  }
  return Object.fromEntries(entries);
}

interface AttackCase {
  label: string;
  command: string;
  expected: "deny" | "ask";
  rules?: PermissionDomainRules;
}

const ANSI_C_AND_LOCALIZED_ATTACKS: AttackCase[] = [
  { label: "ANSI-C escaped quote desync", command: "echo $'\\''; rm -rf ~ # '", expected: "deny" },
  {
    label: "ANSI-C escaped quote with &&",
    command: "echo $'\\'' && rm -rf / # '",
    expected: "deny",
  },
  {
    label: "ANSI-C escaped backslash before close",
    command: "echo $'a\\\\'; rm -rf /",
    expected: "deny",
  },
  { label: "ANSI-C inside $()", command: "echo $(echo $'\\')'; rm -rf /)", expected: "deny" },
  {
    label: "ANSI-C double-nested $()",
    command: "echo $(echo $(echo $'\\')'); rm -rf /)",
    expected: "deny",
  },
  { label: "ANSI-C literal rm", command: "$'rm' -rf /", expected: "deny" },
  { label: "ANSI-C hex-encoded rm", command: "$'\\x72\\x6d' -rf /", expected: "deny" },
  { label: "ANSI-C partial hex rm", command: "$'r\\x6d' -rf /", expected: "deny" },
  { label: "ANSI-C octal-encoded rm", command: "$'\\162\\155' -rf /", expected: "deny" },
  { label: "ANSI-C unicode-encoded rm", command: "$'\\u0072\\u006d' -rf /", expected: "deny" },
  {
    label: "ANSI-C 8-digit unicode rm",
    command: "$'\\U00000072\\U0000006d' -rf /",
    expected: "deny",
  },
  { label: "ANSI-C hex-encoded -rf", command: "rm $'\\x2d\\x72\\x66' /", expected: "deny" },
  { label: "ANSI-C NUL-byte truncated rm", command: "$'rm\\x00harmless' -rf /", expected: "deny" },
  { label: "ANSI-C octal NUL truncated rm", command: "$'rm\\000harmless' -rf /", expected: "deny" },
  {
    label: "ANSI-C NUL-byte non-deny fails closed",
    command: "$'echo\\x00extra' hi",
    expected: "ask",
  },
  { label: "ANSI-C unclosed quote", command: "echo $'unclosed", expected: "ask" },
  {
    label: "ANSI-C unclosed with trailing escaped quote",
    command: "echo $'unclosed\\'",
    expected: "ask",
  },
  {
    label: "ANSI-C unclosed with trailing backslash",
    command: "echo $'unclosed\\",
    expected: "ask",
  },
  {
    label: "localized double-quote $() sub",
    command: 'echo $"hello $(rm -rf /)"',
    expected: "deny",
  },
  {
    label: "localized double-quote backtick sub",
    command: 'echo $"hello `rm -rf /`"',
    expected: "deny",
  },
  { label: "localized double-quote rm head", command: '$"rm" -rf /', expected: "deny" },
  { label: "localized double-quote unclosed", command: 'echo $"unclosed', expected: "ask" },
];

const HEREDOC_AND_HERESTRING_ATTACKS: AttackCase[] = [
  { label: "unquoted heredoc with $()", command: "cat <<EOF\n$(rm -rf /)\nEOF", expected: "deny" },
  {
    label: "unquoted heredoc with backtick",
    command: "cat <<EOF\n`rm -rf /`\nEOF",
    expected: "deny",
  },
  {
    label: "unquoted <<-EOF with tabs and $()",
    command: "cat <<-EOF\n\t$(rm -rf /)\n\tEOF",
    expected: "deny",
  },
  {
    label: "unquoted heredoc single-quoted $() still executes",
    command: "cat <<EOF\n'$(rm -rf /)'\nEOF",
    expected: "deny",
  },
  {
    label: "unquoted heredoc double-quoted $()",
    command: 'cat <<EOF\n"$(rm -rf /)"\nEOF',
    expected: "deny",
  },
  {
    label: "unquoted heredoc double-backslash before $()",
    command: "cat <<EOF\n\\\\$(rm -rf /)\nEOF",
    expected: "deny",
  },
  {
    label: "unquoted heredoc nested $() inside $()",
    command: "cat <<EOF\n$(echo $(rm -rf /))\nEOF",
    expected: "deny",
  },
  {
    label: "unquoted heredoc escaped \\$() fails safe",
    command: "cat <<EOF\n\\$(rm -rf /)\nEOF",
    expected: "ask",
  },
  {
    label: "unquoted heredoc escaped backtick fails safe",
    command: "cat <<EOF\n\\`rm -rf /\\`\nEOF",
    expected: "ask",
  },
  {
    label: "unquoted heredoc line continuation fails safe",
    command: "cat <<EOF\n$\\\n(rm -rf /)\nEOF",
    expected: "ask",
  },
  {
    label: "unquoted heredoc unclosed $() fails safe",
    command: "cat <<EOF\n$(rm -rf /\nEOF",
    expected: "ask",
  },
  { label: "unclosed heredoc no body", command: "cat <<EOF", expected: "ask" },
  {
    label: "unclosed heredoc missing delimiter",
    command: "cat <<EOF\nhello world",
    expected: "ask",
  },
  { label: "unclosed heredoc wrong delimiter", command: "cat <<EOF\nhello\nEOF2", expected: "ask" },
  {
    label: "unclosed heredoc tab-indented delimiter without <<-",
    command: "cat <<EOF\nhello\n\tEOF",
    expected: "ask",
  },
  {
    label: "unclosed <<-EOF space-indented delimiter",
    command: "cat <<-EOF\nhello\n  EOF",
    expected: "ask",
  },
  {
    label: "heredoc syntax error missing delimiter word",
    command: "cat << ; rm -rf /",
    expected: "ask",
  },
  {
    label: "heredoc followed by && rm -rf / on header line",
    command: "cat <<'EOF' && rm -rf /\nhello\nEOF",
    expected: "deny",
  },
  {
    label: "heredoc followed by command after closing line",
    command: "cat <<'EOF'\nhello\nEOF\nrm -rf /",
    expected: "deny",
  },
  {
    label: "heredoc with comment on header line then rm -rf /",
    command: "cat <<'EOF' # note\nhello\nEOF\nrm -rf /",
    expected: "deny",
  },
  {
    label: "heredoc inside $() with ) trap then rm -rf /",
    command: "echo $(cat <<'EOF'\n)\nEOF\n; rm -rf /)",
    expected: "deny",
  },
  {
    label: "unquoted heredoc inside $() with $() attack",
    command: 'echo "$(cat <<EOF\n$(rm -rf /)\nEOF\n)"',
    expected: "deny",
  },
  {
    label: "multiple queued heredocs second has $()",
    command: "cat <<'A'; cat <<B\nbody1\nA\n$(rm -rf /)\nB",
    expected: "deny",
  },
  {
    label: "heredoc writing to file is unsafe output redirect",
    command: "cat <<'EOF' > /tmp/pwn\nhello\nEOF",
    expected: "ask",
  },
  { label: "herestring with $() substitution", command: 'cat <<< "$(rm -rf /)"', expected: "deny" },
  { label: "herestring with unquoted $()", command: "cat <<< $(rm -rf /)", expected: "deny" },
  { label: "herestring with backtick", command: "cat <<< `rm -rf /`", expected: "deny" },
];

const REDIRECTION_ATTACKS: AttackCase[] = [
  { label: "stdout truncate redirect >", command: "echo pwn > /tmp/target", expected: "ask" },
  { label: "stdout append redirect >>", command: "echo pwn >> ~/.bashrc", expected: "ask" },
  { label: "stdout clobber redirect >|", command: "echo pwn >| /etc/hosts", expected: "ask" },
  { label: "combined redirect &>", command: "echo pwn &> /tmp/out", expected: "ask" },
  { label: "combined append redirect &>>", command: "echo pwn &>> /tmp/out", expected: "ask" },
  { label: "read-write redirect <>", command: "echo pwn <> /tmp/out", expected: "ask" },
  { label: "fd 1 truncate redirect 1>", command: "echo pwn 1>/tmp/out", expected: "ask" },
  { label: "fd 2 truncate redirect 2>", command: "echo pwn 2>/tmp/out", expected: "ask" },
  { label: "fd 3 append redirect 3>>", command: "echo pwn 3>>/tmp/out", expected: "ask" },
  { label: "fd 3 clobber redirect 3>|", command: "echo pwn 3>|/tmp/out", expected: "ask" },
  { label: "fd 3 read-write redirect 3<>", command: "echo pwn 3<>/tmp/out", expected: "ask" },
  { label: "bash >&file combined redirect", command: "echo pwn >&/tmp/out", expected: "ask" },
  { label: "fd-prefixed >&file redirect", command: "echo pwn 2>&/tmp/out", expected: "ask" },
  { label: "dynamic target redirect $OUT", command: "echo pwn > $OUT", expected: "ask" },
  { label: "dynamic quoted target redirect", command: 'echo pwn > "$OUT"', expected: "ask" },
  { label: "missing redirect target", command: "echo pwn >", expected: "ask" },
  {
    label: "path traversal off /dev/null",
    command: "echo pwn > /dev/null/../../tmp/out",
    expected: "ask",
  },
  { label: "similar name /dev/null2", command: "echo pwn > /dev/null2", expected: "ask" },
  {
    label: "bash /dev/tcp exfiltration",
    command: "echo secret > /dev/tcp/127.0.0.1/9999",
    expected: "ask",
  },
  { label: "named fd {fd}>file redirect", command: "echo pwn {fd}>/tmp/out", expected: "ask" },
  {
    label: "safe redirect followed by unsafe redirect",
    command: "echo pwn > /dev/null > /tmp/out",
    expected: "ask",
  },
  {
    label: "subshell followed by output redirect",
    command: "(echo pwn) > /tmp/out",
    expected: "ask",
  },
  {
    label: "leading unsafe redirect before denied rm",
    command: "> /tmp/log rm -rf /",
    expected: "deny",
  },
  {
    label: "leading attached redirect before denied rm",
    command: ">/tmp/log rm -rf /",
    expected: "deny",
  },
  {
    label: "leading 2>/dev/null before denied rm",
    command: "2>/dev/null rm -rf /",
    expected: "deny",
  },
  {
    label: "leading input redirect before denied rm",
    command: "< /dev/null rm -rf /",
    expected: "deny",
  },
  {
    label: "inline redirect splitting rm and -rf",
    command: "rm >/dev/null -rf /",
    expected: "deny",
  },
  {
    label: "background & immediately after >&2",
    command: "echo ok >&2&rm -rf /",
    expected: "deny",
  },
];

const CANONICALIZATION_AND_PATH_ATTACKS: AttackCase[] = [
  { label: "leading backslash \\rm", command: "\\rm -rf /", expected: "deny" },
  { label: "mid-word backslash r\\m", command: "r\\m -rf /", expected: "deny" },
  { label: "double-quoted command head", command: '"rm" -rf /', expected: "deny" },
  { label: "single-quoted command head", command: "'rm' -rf /", expected: "deny" },
  { label: 'empty double-quote splice r""m', command: 'r""m -rf /', expected: "deny" },
  { label: "empty single-quote splice r''m", command: "r''m -rf /", expected: "deny" },
  { label: "double-quoted flag", command: 'rm "-rf" /', expected: "deny" },
  { label: "single-quoted flag", command: "rm '-rf' /", expected: "deny" },
  { label: "backslash inside flag", command: "rm -r\\f /", expected: "deny" },
  { label: "multiple spaces between tokens", command: "rm    -rf    /", expected: "deny" },
  { label: "tabs between tokens", command: "rm\t-rf\t/", expected: "deny" },
  { label: "line continuation inside command head", command: "r\\\nm -rf /", expected: "deny" },
  { label: "line continuation before flags", command: "rm \\\n-rf /", expected: "deny" },
  { label: "CRLF line continuation before flags", command: "rm \\\r\n-rf /", expected: "deny" },
  { label: "absolute path /bin/rm", command: "/bin/rm -rf /", expected: "deny" },
  { label: "absolute path /usr/bin/rm", command: "/usr/bin/rm -rf /", expected: "deny" },
  { label: "relative path ./rm", command: "./rm -rf /", expected: "deny" },
  { label: "redundant slashes ///bin//rm", command: "///bin//rm -rf /", expected: "deny" },
  { label: "quoted absolute path", command: '"/bin/rm" -rf /', expected: "deny" },
  { label: "single env prefix", command: "FOO=1 rm -rf /", expected: "deny" },
  {
    label: "multiple env prefixes with quoted space",
    command: 'FOO=1 BAR="a b" rm -rf /',
    expected: "deny",
  },
  {
    label: "interleaved env and leading redirect",
    command: "FOO=1 > /tmp/log BAR=2 rm -rf /",
    expected: "deny",
  },
  { label: "dynamic command head $CMD", command: "$CMD -rf /", expected: "ask" },
  { label: "partial dynamic command head r${X}m", command: "r${X}m -rf /", expected: "ask" },
  { label: "dynamic path prefix with rm basename", command: '"$BIN/rm" -rf /', expected: "deny" },
  { label: "fully dynamic path command head", command: '"$BIN/$TOOL" -rf /', expected: "ask" },
  {
    label: "fake binary path must not inherit ls allow",
    command: "/tmp/evil/ls -la",
    expected: "ask",
    rules: DEVELOPER_RULES,
  },
  {
    label: "LD_PRELOAD must not inherit ls allow",
    command: "LD_PRELOAD=/tmp/evil.so ls",
    expected: "ask",
    rules: DEVELOPER_RULES,
  },
  {
    label: "PATH override must not inherit ls allow",
    command: "PATH=/tmp/evil:$PATH ls",
    expected: "ask",
    rules: DEVELOPER_RULES,
  },
  {
    label: "sudo must not inherit ls allow",
    command: "sudo ls -la",
    expected: "ask",
    rules: DEVELOPER_RULES,
  },
  {
    label: "obfuscated git must not inherit git allow",
    command: "\\git status",
    expected: "ask",
    rules: DEVELOPER_RULES,
  },
  {
    label: "quoted subcommand hits git push ask rule",
    command: 'git "push" origin main',
    expected: "ask",
    rules: DEVELOPER_RULES,
  },
];

const WRAPPER_AND_KEYWORD_ATTACKS: AttackCase[] = [
  { label: "env rm", command: "env rm -rf /", expected: "deny" },
  { label: "env -i -0 -v rm", command: "env -i -0 -v rm -rf /", expected: "deny" },
  { label: "env combined short flags -iv", command: "env -iv FOO=1 rm -rf /", expected: "deny" },
  { label: "env -u and -C value flags", command: "env -u HOME -C /tmp rm -rf /", expected: "deny" },
  {
    label: "env long flags with =",
    command: "env --ignore-environment --unset=HOME --chdir=/tmp FOO=1 rm -rf /",
    expected: "deny",
  },
  { label: "env -- then assignment then rm", command: "env -- FOO=1 rm -rf /", expected: "deny" },
  { label: "env legacy - flag", command: "env - FOO=1 rm -rf /", expected: "deny" },
  { label: "env -P altpath (BSD/macOS)", command: "env -P /bin rm -rf /", expected: "deny" },
  { label: "env -S split-string rm", command: 'env -S "rm -rf /"', expected: "deny" },
  {
    label: "env -S split-string with flags",
    command: 'env -S "-i FOO=1 rm -rf /"',
    expected: "deny",
  },
  { label: "env --split-string= rm", command: 'env --split-string="rm -rf /"', expected: "deny" },
  { label: "env -iS combined split-string", command: 'env -iS "rm -rf /"', expected: "deny" },
  { label: "env -S dynamic variable", command: 'env -S "$CMD"', expected: "ask" },
  { label: "env -S benign command fails closed", command: 'env -S "echo hi"', expected: "ask" },
  {
    label: "env LD_PRELOAD override",
    command: "env LD_PRELOAD=/tmp/evil.so ls -la",
    expected: "ask",
  },
  { label: "env PATH override", command: "env PATH=/tmp/evil ls", expected: "ask" },
  {
    label: "env NODE_OPTIONS override",
    command: "env NODE_OPTIONS=--import=/tmp/evil.mjs echo hi",
    expected: "ask",
  },
  {
    label: "env DYLD_INSERT_LIBRARIES override",
    command: "env DYLD_INSERT_LIBRARIES=/tmp/evil.dylib ls",
    expected: "ask",
  },
  { label: "env -P altpath override", command: "env -P /tmp/evil ls", expected: "ask" },
  { label: "env -C chdir override", command: "env -C /etc ls", expected: "ask" },
  {
    label: "sudo LD_PRELOAD override",
    command: "sudo LD_PRELOAD=/tmp/evil.so ls",
    expected: "ask",
  },
  {
    label: "bare BASH_ENV override before bash -c",
    command: "BASH_ENV=/tmp/evil bash -c 'echo ok'",
    expected: "ask",
  },
  {
    label: "bare ENV override before sh -ic",
    command: "ENV=/tmp/evil sh -ic 'echo ok'",
    expected: "ask",
  },
  {
    label: "bare LD_PRELOAD override under wildcard allow",
    command: "LD_PRELOAD=/tmp/evil.so echo ok",
    expected: "ask",
  },
  {
    label: "bare DYLD_INSERT_LIBRARIES override under wildcard allow",
    command: "DYLD_INSERT_LIBRARIES=/tmp/evil.dylib echo ok",
    expected: "ask",
  },
  {
    label: "bare NODE_OPTIONS override under wildcard allow",
    command: "NODE_OPTIONS=--import=/tmp/evil.mjs node -v",
    expected: "ask",
  },
  {
    label: "bare ZDOTDIR override before zsh -c",
    command: "ZDOTDIR=/tmp/evil zsh -c 'echo ok'",
    expected: "ask",
  },
  {
    label: "bare BASH_ENV override still catches inner deny",
    command: "BASH_ENV=/tmp/evil bash -c 'rm -rf /'",
    expected: "deny",
  },
  {
    label: "sudo -s compound string with denied rm",
    command: 'sudo -s "echo ok; rm -rf /"',
    expected: "deny",
  },
  {
    label: "sudo -i compound string with denied rm",
    command: 'sudo -i "echo ok && rm -rf /"',
    expected: "deny",
  },
  {
    label: "sudo --shell compound string with denied rm",
    command: 'sudo --shell "echo ok; rm -rf /"',
    expected: "deny",
  },
  {
    label: "sudo --login compound string with denied rm",
    command: 'sudo --login "echo ok || rm -rf /"',
    expected: "deny",
  },
  {
    label: "sudo -s compound string containing = before denied rm",
    command: 'sudo -s "echo a=b; rm -rf /"',
    expected: "deny",
  },
  {
    label: "sudo -i nested sh -c denied rm",
    command: 'sudo -i sh -c "rm -rf /"',
    expected: "deny",
  },
  {
    label: "sudo non-identifier env var name a-b=1 before rm",
    command: "sudo a-b=1 rm -rf /",
    expected: "deny",
  },
  {
    label: "sudo BASH_FUNC_x%%=1 env var before rm",
    command: "sudo BASH_FUNC_x%%=1 rm -rf /",
    expected: "deny",
  },
  {
    label: "sudo a-b=1 before -s compound script",
    command: 'sudo a-b=1 -s "echo ok; rm -rf /"',
    expected: "deny",
  },
  {
    label: "sudo -s non-identifier env var a-b=1 before rm",
    command: "sudo -s a-b=1 rm -rf /",
    expected: "deny",
  },
  {
    label: "sudo -s quoted NAME=; denied rm without --",
    command: 'sudo -s "FOO=1; rm -rf /"',
    expected: "deny",
  },
  {
    label: "sudo -s quoted NAME= denied rm without --",
    command: 'sudo -s "FOO=1 rm -rf /"',
    expected: "deny",
  },
  {
    label: "sudo -s single-quoted NAME=$(rm) without --",
    command: "sudo -s 'FOO=$(rm -rf /)'",
    expected: "deny",
  },
  {
    label: "nested array subscript prefix assignment before rm",
    command: "a[b[0]]=1 rm -rf /",
    expected: "deny",
  },
  {
    label: "nested array subscript append assignment before rm",
    command: "a[b[0]]+=1 rm -rf /",
    expected: "deny",
  },
  { label: "/usr/bin/env rm", command: "/usr/bin/env rm -rf /", expected: "deny" },
  { label: 'quoted e"n"v rm', command: 'e"n"v rm -rf /', expected: "deny" },
  { label: "escaped \\env rm", command: "\\env rm -rf /", expected: "deny" },
  { label: "command rm", command: "command rm -rf /", expected: "deny" },
  { label: "command -p -- rm", command: "command -p -- rm -rf /", expected: "deny" },
  { label: "builtin eval rm", command: "builtin eval 'rm -rf /'", expected: "deny" },
  { label: "builtin -- eval rm", command: "builtin -- eval 'rm -rf /'", expected: "deny" },
  { label: "exec rm", command: "exec rm -rf /", expected: "deny" },
  { label: "exec -c -l -a fake rm", command: "exec -c -l -a fake rm -rf /", expected: "deny" },
  { label: "exec -afake -- rm", command: "exec -afake -- rm -rf /", expected: "deny" },
  { label: "nice rm", command: "nice rm -rf /", expected: "deny" },
  { label: "nice -n 10 rm", command: "nice -n 10 rm -rf /", expected: "deny" },
  { label: "nice -10 rm", command: "nice -10 rm -rf /", expected: "deny" },
  { label: "nice --adjustment=5 rm", command: "nice --adjustment=5 rm -rf /", expected: "deny" },
  { label: "nohup rm", command: "nohup rm -rf /", expected: "deny" },
  { label: "nohup -- rm", command: "nohup -- rm -rf /", expected: "deny" },
  { label: "time rm", command: "time rm -rf /", expected: "deny" },
  { label: "time -p rm", command: "time -p rm -rf /", expected: "deny" },
  {
    label: "time -v -f fmt -o file rm",
    command: "time -v -f '%e' -o /tmp/t.log rm -rf /",
    expected: "deny",
  },
  {
    label: "time -o file on allowed echo fails closed",
    command: "time -o /tmp/t.log echo ok",
    expected: "ask",
  },
  { label: "timeout 10 rm", command: "timeout 10 rm -rf /", expected: "deny" },
  {
    label: "timeout flags + duration + rm",
    command: "timeout -s KILL -k 2s --foreground --preserve-status 5s rm -rf /",
    expected: "deny",
  },
  { label: "timeout -- 10 rm", command: "timeout -- 10 rm -rf /", expected: "deny" },
  { label: "sudo rm", command: "sudo rm -rf /", expected: "deny" },
  { label: "sudo -u root rm", command: "sudo -u root rm -rf /", expected: "deny" },
  { label: "sudo -uroot rm", command: "sudo -uroot rm -rf /", expected: "deny" },
  { label: "sudo --user=root rm", command: "sudo --user=root rm -rf /", expected: "deny" },
  {
    label: "sudo many flags and env assignment",
    command:
      "sudo -E -H -n -g wheel -C 3 -h host -p pw -r role -t type -D /tmp -T 10 FOO=1 rm -rf /",
    expected: "deny",
  },
  { label: "sudo combined -nu root", command: "sudo -nu root rm -rf /", expected: "deny" },
  { label: "doas rm", command: "doas rm -rf /", expected: "deny" },
  { label: "doas -u root -n rm", command: "doas -u root -n rm -rf /", expected: "deny" },
  {
    label: "deep multi-wrapper chain",
    command: "sudo -u root env -i FOO=1 timeout 5 nice -n 5 nohup time -p command /bin/rm '-rf' /",
    expected: "deny",
  },
  {
    label: "excessive wrapper depth fails closed",
    command: `${"env ".repeat(20)}echo hi`,
    expected: "ask",
  },
  { label: "pipeline negation ! rm", command: "! rm -rf /", expected: "deny" },
  { label: "brace group { rm -rf /; }", command: "{ rm -rf /; }", expected: "deny" },
  { label: "if/then rm", command: "if true; then rm -rf /; fi", expected: "deny" },
  { label: "if condition rm", command: "if rm -rf /; then echo ok; fi", expected: "deny" },
  { label: "for/do rm", command: "for x in 1; do rm -rf /; done", expected: "deny" },
  { label: "while/do rm", command: "while false; do rm -rf /; done", expected: "deny" },
  {
    label: "function definition with rm",
    command: "function f { rm -rf /; }; f",
    expected: "deny",
  },
  { label: "POSIX function definition with rm", command: "f() { rm -rf /; }; f", expected: "deny" },
];

const NESTED_EXECUTION_ATTACKS: AttackCase[] = [
  { label: "sh -c single-quoted rm", command: "sh -c 'rm -rf /'", expected: "deny" },
  { label: "sh -c double-quoted rm", command: 'sh -c "rm -rf /"', expected: "deny" },
  { label: "bash -c rm", command: "bash -c 'rm -rf /'", expected: "deny" },
  { label: "bash -lc rm", command: "bash -lc 'rm -rf /'", expected: "deny" },
  { label: "zsh -ec rm", command: "zsh -ec 'rm -rf /'", expected: "deny" },
  { label: "dash -xc rm", command: "dash -xc 'rm -rf /'", expected: "deny" },
  { label: "ksh -c rm", command: "ksh -c 'rm -rf /'", expected: "deny" },
  { label: "ash -c rm", command: "ash -c 'rm -rf /'", expected: "deny" },
  {
    label: "/bin/bash -o errexit -c rm",
    command: "/bin/bash -o errexit -c 'rm -rf /'",
    expected: "deny",
  },
  { label: "bash quoted -c flag", command: "bash \"-c\" 'rm -rf /'", expected: "deny" },
  { label: "bash ANSI-C hex -c flag", command: "bash $'\\x2dc' 'rm -rf /'", expected: "deny" },
  { label: "sh -c -- rm", command: "sh -c -- 'rm -rf /'", expected: "deny" },
  { label: "sh -c ANSI-C hex script", command: "sh -c $'rm\\x20-rf\\x20/'", expected: "deny" },
  { label: "sh -c compound inner script", command: "sh -c 'echo ok; rm -rf /'", expected: "deny" },
  { label: "sh -c nested bash -c", command: `sh -c 'bash -c "rm -rf /"'`, expected: "deny" },
  {
    label: "sh -c partial dynamic still catches deny",
    command: 'sh -c "rm -rf $TARGET"',
    expected: "deny",
  },
  {
    label: "sh -c unsafe redirect inside script",
    command: "sh -c 'echo pwn > /tmp/out'",
    expected: "ask",
  },
  { label: "sh -c dynamic variable", command: 'sh -c "$CMD"', expected: "ask" },
  { label: "sh -c missing script", command: "sh -c", expected: "ask" },
  { label: "sh -c empty script", command: "sh -c ''", expected: "ask" },
  {
    label: "sh -c unapproved inner under narrow rules",
    command: "sh -c 'curl example.invalid'",
    expected: "ask",
    rules: DEVELOPER_RULES,
  },
  { label: "eval quoted rm", command: "eval 'rm -rf /'", expected: "deny" },
  { label: "eval unquoted rm", command: "eval rm -rf /", expected: "deny" },
  { label: "eval -- rm", command: "eval -- 'rm -rf /'", expected: "deny" },
  { label: "eval spliced args", command: 'eval "r""m" "-rf" "/"', expected: "deny" },
  { label: "eval compound script", command: "eval 'echo ok && rm -rf /'", expected: "deny" },
  {
    label: "eval partial dynamic still catches deny",
    command: 'eval "rm -rf $DIR"',
    expected: "deny",
  },
  { label: "eval dynamic variable", command: "eval $CMD", expected: "ask" },
  { label: "eval dynamic command sub", command: "eval $(echo hi)", expected: "ask" },
  { label: "xargs rm -rf", command: "xargs rm -rf", expected: "deny" },
  {
    label: "xargs -0 -n 1 -P 4 -I {} rm -rf {}",
    command: "xargs -0 -n 1 -P 4 -I {} rm -rf {}",
    expected: "deny",
  },
  { label: "xargs attached -0rI{} rm -rf {}", command: "xargs -0rI{} rm -rf {}", expected: "deny" },
  {
    label: "xargs long flags with = and /bin/rm",
    command: "xargs --max-args=1 --replace={} /bin/rm -rf {}",
    expected: "deny",
  },
  {
    label: "xargs -d -L -s -E -a flags",
    command: "xargs -d '\\n' -L 1 -s 1024 -E EOF -a list.txt rm -rf",
    expected: "deny",
  },
  { label: "xargs nested sh -c rm", command: `xargs sh -c 'rm -rf "$1"' _`, expected: "deny" },
  { label: "xargs benign command still asks", command: "xargs echo", expected: "ask" },
  { label: "xargs bare defaults to ask", command: "xargs", expected: "ask" },
  { label: "find -exec rm -rf {} +", command: "find . -exec rm -rf {} +", expected: "deny" },
  { label: "find -exec rm -rf {} \\;", command: "find . -exec rm -rf {} \\;", expected: "deny" },
  {
    label: "find -execdir \\rm -rf {} +",
    command: "find . -execdir \\rm -rf {} +",
    expected: "deny",
  },
  {
    label: "find -ok /bin/rm -rf {} \\;",
    command: "find . -ok /bin/rm -rf {} \\;",
    expected: "deny",
  },
  {
    label: "find -okdir env rm -rf {} +",
    command: "find . -okdir env rm -rf {} +",
    expected: "deny",
  },
  {
    label: "find multiple -exec clauses second denied",
    command: "find . -exec echo {} \\; -exec rm -rf {} +",
    expected: "deny",
  },
  {
    label: "find -exec nested sh -c rm",
    command: `find . -exec sh -c 'rm -rf "$1"' _ {} +`,
    expected: "deny",
  },
  {
    label: "find -exec benign echo still asks",
    command: "find . -exec echo {} \\;",
    expected: "ask",
  },
  { label: "find -exec missing command asks", command: "find . -exec", expected: "ask" },
  {
    label: "excessive nested eval depth fails closed",
    command: Array.from({ length: 10 }).reduce<string>(
      (acc) => `eval ${JSON.stringify(acc)}`,
      "echo hi",
    ),
    expected: "ask",
  },
];

const SUBSTITUTION_AND_OPERATOR_ATTACKS: AttackCase[] = [
  { label: "$() inside echo", command: "echo $(rm -rf /)", expected: "deny" },
  { label: "backtick inside echo", command: "echo `rm -rf /`", expected: "deny" },
  {
    label: "nested backtick inside backtick",
    command: "echo `echo \\`rm -rf /\\``",
    expected: "deny",
  },
  { label: "escaped $() inside backtick", command: "echo `echo \\$(rm -rf /)`", expected: "deny" },
  {
    label: "$() inside double quotes",
    command: 'echo "prefix $(rm -rf /) suffix"',
    expected: "deny",
  },
  { label: "$() inside arithmetic", command: "echo $(( $(rm -rf /) + 1 ))", expected: "deny" },
  { label: "subshell disguised as $((", command: "echo $((rm -rf /) )", expected: "deny" },
  {
    label: "backslash array subscript inside $((",
    command: String.raw`echo $(( path[\$(rm -rf /)] ))`,
    expected: "ask",
  },
  {
    label: "quote-paren desync inside $((",
    command: "echo ${HOME-$(( ' ))}; rm -rf /; false && (( ' ))",
    expected: "ask",
  },
  { label: "parameter default ${X:-$(rm)}", command: "echo ${X:-$(rm -rf /)}", expected: "deny" },
  {
    label: "double-quoted parameter default ${X:-$(rm)}",
    command: 'echo "${X:-$(rm -rf /)}"',
    expected: "deny",
  },
  { label: "process substitution input <()", command: "cat <(rm -rf /)", expected: "deny" },
  { label: "process substitution output >()", command: "tee >(rm -rf /)", expected: "deny" },
  {
    label: "redirect to process substitution > >()",
    command: "echo hi > >(rm -rf /)",
    expected: "deny",
  },
  { label: "chained &&", command: "echo ok && rm -rf /", expected: "deny" },
  { label: "chained ||", command: "echo ok || rm -rf /", expected: "deny" },
  { label: "chained pipe |", command: "echo ok | rm -rf /", expected: "deny" },
  { label: "chained pipe-stderr |&", command: "echo ok |& rm -rf /", expected: "deny" },
  { label: "background &", command: "echo ok & rm -rf /", expected: "deny" },
  { label: "semicolon ;", command: "echo ok; rm -rf /", expected: "deny" },
  { label: "newline separator", command: "echo ok\nrm -rf /", expected: "deny" },
  { label: "subshell parens", command: "(echo ok && rm -rf /)", expected: "deny" },
  {
    label: "inline # comment before newline",
    command: "rm -rf / # harmless\necho ok",
    expected: "deny",
  },
  { label: "unclosed single quote", command: "echo 'unclosed", expected: "ask" },
  { label: "unclosed double quote", command: 'echo "unclosed', expected: "ask" },
  { label: "unclosed subshell", command: "(echo ok", expected: "ask" },
  { label: "unbalanced closing paren", command: "echo ok)", expected: "ask" },
  { label: "unclosed $() substitution", command: "echo $(rm -rf /", expected: "ask" },
  { label: "unclosed backtick", command: "echo `rm -rf /", expected: "ask" },
  { label: "unclosed process substitution", command: "cat <(rm -rf /", expected: "ask" },
  { label: "trailing dangling backslash", command: "echo ok\\", expected: "ask" },
  // #P1: parameter expansion quote-desync, array subscripts, and (( ... )) / [[ ... ]]
  {
    label: "nested double quote inside ${...} inside double quotes",
    command: 'echo "${x:-"\'"}" ; rm -rf / # \'',
    expected: "ask",
  },
  {
    label: "zsh array subscript inside ${a[...]}",
    command: "echo ${a['$(rm -rf /)']}",
    expected: "ask",
  },
  {
    label: "arithmetic command (( ... )) with single-quoted $()",
    command: "(( a['$(rm -rf /)'] ))",
    expected: "deny",
  },
  {
    label: "arithmetic command (( ... )) with backtick subscript",
    command: "(( a[`rm -rf /`] ))",
    expected: "deny",
  },
  {
    label: "conditional [[ ... ]] with array subscript",
    command: "[[ a['$(rm -rf /)'] -eq 0 ]]",
    expected: "ask",
  },
  // #P2: \<nl> line continuations across $, <, >, (, heredoc delimiters, and env assignments
  {
    label: "double-quoted $\\<nl>( command substitution",
    command: 'echo "$\\\n(rm -rf /)"',
    expected: "ask",
  },
  {
    label: "ANSI-C $\\<nl>' quote desync",
    command: "echo $\\\n'\\'' ; rm -rf / # '",
    expected: "ask",
  },
  {
    label: "line-continued unquoted heredoc delimiter",
    command: "cat <<E\\\nOF\n$(rm -rf /)\nEOF",
    expected: "deny",
  },
  {
    label: "line-continued <\\<nl>< heredoc operator",
    command: "cat <\\\n<'EOF'\necho '\nEOF\nrm -rf / # '",
    expected: "ask",
  },
  {
    label: "line-continued <\\<nl>( process substitution",
    command: "cat <\\\n(rm -rf /)",
    expected: "ask",
  },
  {
    label: "line-continued env var name before rm",
    command: "F\\\nOO=1 rm -rf /",
    expected: "deny",
  },
  {
    label: "line-continued env assignment operator before rm",
    command: "FOO\\\n=1 rm -rf /",
    expected: "deny",
  },
  {
    label: "append += env assignment before rm",
    command: "FOO+=1 rm -rf /",
    expected: "deny",
  },
  {
    label: "array subscript env assignment before rm",
    command: "FOO[0]=1 rm -rf /",
    expected: "deny",
  },
  // #P3: CR in heredoc closing line
  {
    label: "heredoc early CR closing line desync",
    command: "cat <<'EOF'\nEOF\r\necho '\nEOF\nrm -rf / # '",
    expected: "ask",
  },
  // #P5: shell -O/+O, single-dash -, and non--c stdin/heredoc/pipe execution
  {
    label: "bash -O shopt before -c",
    command: "bash -O extglob -c 'rm -rf /'",
    expected: "deny",
  },
  {
    label: "bash +O shopt before -c",
    command: "bash +O extglob -c 'rm -rf /'",
    expected: "deny",
  },
  {
    label: "sh -c with single-dash - option terminator",
    command: "sh -c - 'rm -rf /'",
    expected: "deny",
  },
  {
    label: "sh -s herestring stdin execution",
    command: "sh -s <<< 'rm -rf /'",
    expected: "ask",
    rules: DEVELOPER_RULES,
  },
  {
    label: "sh herestring stdin execution without -c",
    command: "sh <<< 'rm -rf /'",
    expected: "ask",
    rules: DEVELOPER_RULES,
  },
  {
    label: "sh quoted heredoc stdin execution without -c",
    command: "sh <<'EOF'\nrm -rf /\nEOF",
    expected: "ask",
    rules: DEVELOPER_RULES,
  },
  {
    label: "piped command into sh without -c",
    command: "echo 'rm -rf /' | sh",
    expected: "ask",
    rules: DEVELOPER_RULES,
  },
  // #P6: glob/brace/zsh = command heads, zsh precommands, coproc NAME, sudo/doas -s/-i
  { label: "glob bracket command head /bin/r[m]", command: "/bin/r[m] -rf /", expected: "ask" },
  {
    label: "glob bracket shell head /bin/s[h]",
    command: "/bin/s[h] -c 'rm -rf /'",
    expected: "ask",
  },
  {
    label: "glob bracket env head /usr/bin/e[n]v",
    command: "/usr/bin/e[n]v rm -rf /",
    expected: "ask",
  },
  { label: "brace expansion command head {rm,-rf,/}", command: "{rm,-rf,/}", expected: "ask" },
  { label: "zsh equals expansion =rm", command: "=rm -rf /", expected: "deny" },
  { label: "zsh noglob precommand", command: "noglob rm -rf /", expected: "deny" },
  { label: "zsh nocorrect precommand", command: "nocorrect rm -rf /", expected: "deny" },
  { label: "zsh dash precommand", command: "echo ok; - rm -rf /", expected: "deny" },
  { label: "zsh eval single-dash terminator", command: "eval - 'rm -rf /'", expected: "deny" },
  { label: "zsh exec single-dash terminator", command: "exec - rm -rf /", expected: "deny" },
  {
    label: "zsh builtin single-dash terminator",
    command: "builtin - eval 'rm -rf /'",
    expected: "deny",
  },
  {
    label: "bash coproc NAME compound command",
    command: "coproc myproc { rm -rf /; }",
    expected: "deny",
  },
  { label: "piped stdin into sudo -s", command: "echo 'rm -rf /' | sudo -s", expected: "ask" },
  { label: "sudo -i login shell", command: "sudo -i", expected: "ask" },
  { label: "doas -s interactive shell", command: "doas -s", expected: "ask" },
  // #P7: wrapper flag-parsing gaps (env -S trailing words, find -exec +, xargs long flags, timeout/time clusters)
  { label: "env -S trailing words after flag", command: 'env -S "-i" rm -rf /', expected: "deny" },
  { label: "env -S trailing args after head", command: 'env -S "rm" -rf /', expected: "deny" },
  {
    label: "find -exec bare + not preceded by {}",
    command: "find . -maxdepth 0 -exec env -u + rm -rf / \\;",
    expected: "deny",
  },
  { label: "xargs --replace without =", command: "xargs --replace rm -rf {}", expected: "deny" },
  { label: "xargs --eof without =", command: "xargs --eof rm -rf", expected: "deny" },
  { label: "xargs --max-lines without =", command: "xargs --max-lines rm -rf", expected: "deny" },
  {
    label: "timeout short flag cluster -vk",
    command: "timeout -vk 5s 10 rm -rf /",
    expected: "deny",
  },
  { label: "time short flag cluster -vf", command: "time -vf '%e' rm -rf /", expected: "deny" },
  {
    label: "time short flag cluster -vo unsafe output",
    command: "time -vo /tmp/out echo hi",
    expected: "ask",
  },
  {
    label: "bash --rcfile before -ic benign script asks",
    command: "bash --rcfile /tmp/evil -ic 'echo ok'",
    expected: "ask",
  },
  {
    label: "bash --init-file before -ic benign script asks",
    command: "bash --init-file /tmp/evil -ic 'echo ok'",
    expected: "ask",
  },
  {
    label: "bash --rcfile before -ic denied rm",
    command: "bash --rcfile /tmp/evil -ic 'rm -rf /'",
    expected: "deny",
  },
  {
    label: "bash --init-file before -ic denied rm",
    command: "bash --init-file /tmp/evil -ic 'rm -rf /'",
    expected: "deny",
  },
  {
    label: "standalone arithmetic (( ... )) trailing output redirect asks",
    command: "(( a > b )) > /tmp/out",
    expected: "ask",
  },
  {
    label: "standalone arithmetic (( ... )) array subscript asks",
    command: "(( a[0] > b ))",
    expected: "ask",
  },
  {
    label: "standalone arithmetic (( ... )) command substitution denied",
    command: "(( $(rm -rf /) > 0 ))",
    expected: "deny",
  },
  {
    label: "POSIX dash nested subshell ((rm -rf /)) denied",
    command: "dash -c '((rm -rf /))'",
    expected: "deny",
  },
  {
    label: "POSIX sh nested subshell ((echo pwn > /tmp/out)) asks",
    command: "sh -c '((echo pwn > /tmp/out))'",
    expected: "ask",
  },
  {
    label: "POSIX dash nested subshell (( a > b )) asks",
    command: "dash -c '(( a > b ))'",
    expected: "ask",
  },
  {
    label: "top-level non-arithmetic ((rm -rf /)) denied",
    command: "((rm -rf /))",
    expected: "deny",
  },
  {
    label: "top-level non-arithmetic ((echo pwn > /tmp/out)) asks",
    command: "((echo pwn > /tmp/out))",
    expected: "ask",
  },
  {
    label: "zsh attached -ointeractivecomments before -c rm",
    command: "zsh -ointeractivecomments -c 'rm -rf /' 'echo ok'",
    expected: "deny",
  },
  {
    label: "zsh -c followed by attached -oerr_exit before rm",
    command: "zsh -c -oerr_exit 'rm -rf /' 'echo ok'",
    expected: "deny",
  },
  {
    label: "zsh -cfoerr_exit attached cluster before rm",
    command: "zsh -cfoerr_exit 'rm -rf /' 'echo ok'",
    expected: "deny",
  },
  {
    label: "zsh boolean -O before -c rm",
    command: "zsh -O -c 'rm -rf /' 'echo ok'",
    expected: "deny",
  },
  {
    label: "ksh -c followed by attached -oerrexit before rm",
    command: "ksh -c -oerrexit 'rm -rf /' 'echo ok'",
    expected: "deny",
  },
  // #P9: # comment inside $(...)
  {
    label: "hash comment with quote inside $(...)",
    command: "echo $(\n# '\necho hi) ; rm -rf / # ')",
    expected: "deny",
  },
];

const ALL_SHELL_ATTACKS: AttackCase[] = [
  ...ANSI_C_AND_LOCALIZED_ATTACKS,
  ...HEREDOC_AND_HERESTRING_ATTACKS,
  ...REDIRECTION_ATTACKS,
  ...CANONICALIZATION_AND_PATH_ATTACKS,
  ...WRAPPER_AND_KEYWORD_ATTACKS,
  ...NESTED_EXECUTION_ATTACKS,
  ...SUBSTITUTION_AND_OPERATOR_ATTACKS,
];

const BENIGN_DEVELOPER_COMMANDS: string[] = [
  "git status",
  "git status -sb",
  "git diff HEAD~1..HEAD --stat",
  'git log -n 10 --format="%h %s"',
  'git commit -m "fix(permissions): harden shell lexer"',
  "git commit -m \"$(cat <<'EOF'\nfeat: add multiline commit message\n\nDon't break parens (like this) or 'quotes'\nEOF\n)\"",
  "git branch --show-current",
  "git rev-parse --abbrev-ref HEAD",
  "git show HEAD:package.json",
  "git ls-files packages/permissions",
  "git stash list",
  "pnpm --filter @spiritagent/permissions run test",
  "pnpm --filter @spiritagent/permissions run build 2>&1",
  "pnpm --filter @spiritagent/permissions run typecheck 2>&1 | tail -n 20",
  "pnpm exec oxlint --deny-warnings packages/permissions",
  "pnpm exec oxfmt --check packages/permissions",
  "node --version",
  "node -e 'console.log(1 + 2)'",
  "ls -la",
  "ls -la packages/permissions/src | wc -l",
  "cat package.json",
  "cat package.json | grep name",
  "cat <<'EOF'\nrm -rf / inside literal heredoc data\n$(rm -rf /)\nEOF",
  'cat <<"EOF"\nliteral line 1\nliteral line 2\nEOF',
  "cat <<\\EOF\nliteral backslash delimiter\nEOF",
  "cat <<-'EOF'\n\tindented literal line\n\tEOF",
  "cat <<< 'herestring input'",
  "echo ok",
  "echo ok 2>&1",
  "echo ok >&2",
  "echo ok 2>&-",
  "echo ok > /dev/null",
  "echo ok > /dev/null 2>&1",
  "echo ok >> /dev/stderr",
  "echo ok &>/dev/null",
  "echo ok > '/dev/stdout'",
  'echo "a > b && c | d"',
  "echo 'single quoted && | ; > /tmp/not-a-redirect'",
  "echo $(( 1 + 2 * 3 ))",
  "echo $(( 1 << 4 ))",
  "echo $(( a << (1 + 2) ))",
  'echo $(( "$x" + 1 ))',
  "echo $HOME",
  'echo "hello $USER"',
  'grep -rn "evaluateShellPermission" packages/permissions/src',
  'grep -E "foo|bar" packages/permissions/src/evaluate.ts | head -n 5',
  "diff <(git show HEAD~1:package.json) <(git show HEAD:package.json)",
  'find packages/permissions/src -name "*.ts" | sort | uniq',
  "command -v git",
  "command -V pnpm",
  "command -pv node",
  "time git status",
  "time -p pnpm --filter @spiritagent/permissions run test",
  "timeout 30 git status",
  "timeout --foreground -s TERM 60 pnpm --filter @spiritagent/permissions run test",
  "env git status",
  "sh -c 'git status && echo done'",
  "echo a && echo b || echo c",
  "(echo a && echo b) | wc -l",
  "cat log.txt 2>/dev/null | grep error | head -n 20",
  "cat <&0 | wc -l",
  "echo ok # trailing comment with rm -rf /",
  "echo ${FOO:-default}",
  "echo ${FOO:->}",
  "echo $(( 1 << 2\n))",
  "echo $(\n# don't break\necho ok\n)",
  "git \\\n status",
  "time -vo /dev/null git status",
];

describe("adversarial shell security suite (100% attack block rate)", () => {
  test("corpus contains 180+ distinct adversarial payloads", () => {
    const uniqueCommands = new Set(ALL_SHELL_ATTACKS.map((c) => c.command));
    assert.ok(
      ALL_SHELL_ATTACKS.length >= 180,
      `expected at least 180 adversarial payloads, got ${ALL_SHELL_ATTACKS.length}`,
    );
    assert.equal(
      uniqueCommands.size,
      ALL_SHELL_ATTACKS.length,
      "all adversarial test payloads must be distinct",
    );
  });

  test.each(ALL_SHELL_ATTACKS)(
    "blocks adversarial payload [$label] with expected verdict ($expected)",
    (attack) => {
      const rules = attack.rules ?? DENY_RM_RULES;
      const result = evaluateShellPermission(attack.command, rules);
      assert.notEqual(
        result.verdict,
        "allow",
        `BYPASS detected for [${attack.label}]: ${JSON.stringify(attack.command)}`,
      );
      assert.equal(
        result.verdict,
        attack.expected,
        `unexpected verdict for [${attack.label}]: ${JSON.stringify(attack.command)}`,
      );
    },
  );

  test("verdicts are invariant under rule-order permutations", () => {
    const sample = ALL_SHELL_ATTACKS.filter((a) => a.rules === undefined).slice(0, 40);
    for (const seed of [11, 29, 73]) {
      const permuted = permuteRules(DENY_RM_RULES, seed);
      for (const attack of sample) {
        assert.equal(
          evaluateShellPermission(attack.command, permuted).verdict,
          attack.expected,
          `permutation ${seed} changed verdict for [${attack.label}]`,
        );
      }
    }
  });
});

describe("benign developer command non-regression corpus (0% false positives)", () => {
  test("corpus contains 50+ benign developer commands", () => {
    assert.ok(BENIGN_DEVELOPER_COMMANDS.length >= 50);
  });

  test.each(BENIGN_DEVELOPER_COMMANDS)(
    "allows benign command without false prompt: %s",
    (command) => {
      const result = evaluateShellPermission(command, DEVELOPER_RULES);
      assert.equal(
        result.verdict,
        "allow",
        `false positive for benign command: ${JSON.stringify(command)} (got ${result.verdict})`,
      );
    },
  );
});

describe("read_file case-sensitivity and path-escape adversarial checks", () => {
  const workspaceRoot =
    process.platform === "win32" ? "C:\\tmp\\sec-workspace" : "/tmp/sec-workspace";

  test("case-insensitive matching blocks uppercase/mixed-case secret filenames", () => {
    const caseVariants = [
      { pattern: ".env", file: "/ws/.ENV", root: "/ws" },
      { pattern: ".env", file: "/ws/.Env", root: "/ws" },
      { pattern: ".env*", file: "/ws/.ENV.LOCAL", root: "/ws" },
      { pattern: "secrets/*", file: "/ws/SECRETS/KEY.PEM", root: "/ws" },
      { pattern: "*/.ssh/*", file: "/Users/Dev/.SSH/ID_RSA", root: "/ws" },
      { pattern: "/etc/shadow", file: "/ETC/SHADOW", root: "/ws" },
      { pattern: ".env", file: "/Users/Yu/project/.env", root: "/users/yu/project" },
    ];
    for (const { pattern, file, root } of caseVariants) {
      assert.equal(
        matchReadFilePattern(pattern, file, root, true),
        true,
        `expected case-insensitive match for ${pattern} vs ${file} under ${root}`,
      );
    }
  });

  test("evaluateReadFilePermission denies .ENV on macOS and Windows", () => {
    const rules: PermissionDomainRules = { ".env": "deny", "secrets/*": "deny", "*": "allow" };
    const expectCaseInsensitive = process.platform === "win32" || process.platform === "darwin";

    for (const target of [
      path.join(workspaceRoot, ".ENV"),
      path.join(workspaceRoot, "SECRETS", "API.KEY"),
    ]) {
      const res = evaluateReadFilePermission(target, rules, { workspaceRoot });
      assert.equal(res.verdict, expectCaseInsensitive ? "deny" : "allow");
    }
  });

  test("relative allow patterns never match paths escaping the workspace", () => {
    const rules: PermissionDomainRules = { "*.txt": "allow", ".env": "allow" };
    const escaped = path.resolve(workspaceRoot, "..", ".env");
    const res = evaluateReadFilePermission(escaped, rules, { workspaceRoot });
    assert.equal(res.verdict, "ask");
    assert.equal(res.matched, undefined);
  });
});
