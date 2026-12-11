import assert from "node:assert/strict";
import { homedir } from "node:os";
import path from "node:path";
import { test } from "vitest";

import type { PermissionDomainRules } from "@spiritagent/config/credentials";
import { normalizeReadFilePattern } from "./config-io.js";
import {
  evaluateReadFilePermission,
  evaluateShellPermission,
  matchReadFilePattern,
} from "./evaluate.js";

function shuffle<T>(items: T[], seed: number): T[] {
  // Deterministic LCG shuffle so permutations are reproducible.
  const result = [...items];
  let state = seed;
  for (let i = result.length - 1; i > 0; i -= 1) {
    state = (state * 1103515245 + 12345) % 2147483648;
    const j = state % (i + 1);
    [result[i], result[j]] = [result[j]!, result[i]!];
  }
  return result;
}

function permuteRules(rules: PermissionDomainRules, seed: number): PermissionDomainRules {
  return Object.fromEntries(shuffle(Object.entries(rules), seed));
}

/**
 * Platform-correct absolute fixture path: path.join(path.sep, ...) is only
 * drive-relative on win32, which would break absolute-pattern classification.
 */
function abs(...parts: string[]): string {
  return process.platform === "win32" ? `C:\\${parts.join("\\")}` : path.join("/", ...parts);
}

test("rule priority is order-independent: deny beats allow regardless of JSON order", () => {
  // The anti-last-match-wins case: `*` allow must NOT override the deny.
  const rules: PermissionDomainRules = { "rm -rf *": "deny", "*": "allow" };
  for (const seed of [1, 2, 3, 42]) {
    const result = evaluateShellPermission("rm -rf /", permuteRules(rules, seed));
    assert.equal(result.verdict, "deny");
    assert.deepEqual(result.matched, { pattern: "rm -rf *", action: "deny" });
  }
});

test("shuffling a rule set never changes verdicts", () => {
  const rules: PermissionDomainRules = {
    "*": "allow",
    "git push *": "ask",
    "rm -rf *": "deny",
    "sudo *": "ask",
  };
  const commands = ["ls -la", "git push origin main", "rm -rf /tmp/x", "sudo apt update"];
  for (const seed of [7, 13, 99, 1234]) {
    const shuffled = permuteRules(rules, seed);
    for (const command of commands) {
      assert.equal(
        evaluateShellPermission(command, shuffled).verdict,
        evaluateShellPermission(command, rules).verdict,
        `verdict for ${JSON.stringify(command)} changed under permutation ${seed}`,
      );
    }
  }
});

test("deny beats ask and allow; ask beats allow", () => {
  const rules: PermissionDomainRules = {
    "*": "allow",
    "git *": "ask",
    "git push *": "deny",
  };
  const denied = evaluateShellPermission("git push origin", rules);
  assert.equal(denied.verdict, "deny");
  assert.deepEqual(denied.matched, { pattern: "git push *", action: "deny" });

  const asked = evaluateShellPermission("git status", rules);
  assert.equal(asked.verdict, "ask");
  assert.deepEqual(asked.matched, { pattern: "git *", action: "ask" });

  assert.equal(evaluateShellPermission("ls", rules).verdict, "allow");
});

test("matched is the most specific (longest) pattern at the winning priority", () => {
  const rules: PermissionDomainRules = { "rm *": "deny", "rm -rf *": "deny" };
  const result = evaluateShellPermission("rm -rf /", rules);
  assert.deepEqual(result.matched, { pattern: "rm -rf *", action: "deny" });
});

test("matched prefers the specific ask rule over a match-all ask rule, order-independently", () => {
  for (const rules of [
    { "*": "ask", "git push *": "ask" },
    { "git push *": "ask", "*": "ask" },
  ] satisfies PermissionDomainRules[]) {
    const result = evaluateShellPermission("git push origin main", rules);
    assert.equal(result.verdict, "ask");
    assert.deepEqual(result.matched, { pattern: "git push *", action: "ask" });
  }
});

test("composite shell aggregation: any deny -> deny, else any ask -> ask, else allow", () => {
  const rules: PermissionDomainRules = { "echo *": "allow", "rm -rf *": "deny" };

  const withDeny = evaluateShellPermission("echo hi && rm -rf /", rules);
  assert.equal(withDeny.verdict, "deny");
  assert.deepEqual(withDeny.matched, { pattern: "rm -rf *", action: "deny" });

  const withAsk = evaluateShellPermission("echo hi && unknown-cmd", rules);
  assert.equal(withAsk.verdict, "ask");

  const allAllow = evaluateShellPermission("echo a && echo b", rules);
  assert.equal(allAllow.verdict, "allow");
  assert.deepEqual(allAllow.matched, { pattern: "echo *", action: "allow" });
});

test("shell segment detail reports each simple command with its own verdict", () => {
  const rules: PermissionDomainRules = { "echo *": "allow", "rm -rf *": "deny" };
  const result = evaluateShellPermission("echo ok && rm -rf /", rules);
  assert.equal(result.segments?.length, 2);
  assert.deepEqual(result.segments?.[0], {
    segment: "echo ok",
    verdict: "allow",
    matched: { pattern: "echo *", action: "allow" },
  });
  assert.deepEqual(result.segments?.[1], {
    segment: "rm -rf /",
    verdict: "deny",
    matched: { pattern: "rm -rf *", action: "deny" },
  });
});

test("command substitution content is evaluated (echo $(rm -rf /) is denied)", () => {
  const rules: PermissionDomainRules = { "echo *": "allow", "rm -rf *": "deny" };
  const result = evaluateShellPermission("echo $(rm -rf /)", rules);
  assert.equal(result.verdict, "deny");
  assert.equal(result.segments?.length, 2);
});

test("arithmetic expansion cannot hide a command from shell rules", () => {
  const rules: PermissionDomainRules = { "echo *": "allow", "rm -rf *": "deny" };
  for (const command of [
    "echo $(( $(rm -rf /) + 1 ))",
    'echo $(( "$(rm -rf /)" ))',
    "echo $((rm -rf /) )",
  ]) {
    const result = evaluateShellPermission(command, rules);
    assert.equal(result.verdict, "deny", `verdict for ${JSON.stringify(command)}`);
    assert.deepEqual(result.matched, { pattern: "rm -rf *", action: "deny" });
  }
  for (const command of [
    String.raw`echo $(( path[\$(rm -rf x)] ))`,
    String.raw`echo $(( a[\`rm -rf x\`] ))`,
    String.raw`echo "$(( a[\$(rm -rf x)] + 1 ))"`,
    String.raw`echo $(( path[path[\\\$(rm -rf x)]] ))`,
    "echo $(( $\\\n(rm -rf x) ))",
    "echo ${HOME-$(( ' ))}; rm -rf x; false && (( ' ))",
    'echo ${HOME-$(( " ))}; rm -rf x; false && (( " ))',
    "echo ${HOME-$((echo ' ))}; rm -rf x # ' ) )",
    "echo $(( '))' + $(rm -rf x) )) # '",
  ]) {
    const result = evaluateShellPermission(command, rules);
    assert.equal(result.verdict, "ask", `verdict for ${JSON.stringify(command)}`);
    assert.equal(result.matched, undefined);
  }
  for (const command of [
    "echo $(( 1 + 2 ))",
    "echo $(( (1 + 2) * 3 ))",
    'echo $(( "$x" + 1 ))',
    "echo $(( $(echo ')') ))",
  ]) {
    assert.equal(
      evaluateShellPermission(command, rules).verdict,
      "allow",
      `verdict for ${JSON.stringify(command)}`,
    );
  }
});

test("inline # comment followed by a newline cannot bypass a shell deny rule", () => {
  const rules: PermissionDomainRules = { "echo *": "allow", "rm -rf *": "deny" };
  const result = evaluateShellPermission("rm -rf / # note\necho ok", rules);
  assert.equal(result.verdict, "deny");
  assert.deepEqual(result.matched, { pattern: "rm -rf *", action: "deny" });
});

test("shell no-match is a fail-safe ask with matched undefined", () => {
  const result = evaluateShellPermission("some-random-command --flag", { "echo *": "allow" });
  assert.equal(result.verdict, "ask");
  assert.equal(result.matched, undefined);
});

test("shell parse failure is a fail-safe ask: never allow, never spurious deny", () => {
  assert.equal(evaluateShellPermission('echo "unclosed', { "*": "allow" }).verdict, "ask");
  assert.equal(evaluateShellPermission('echo "unclosed', { "*": "deny" }).verdict, "ask");
  const result = evaluateShellPermission("echo $(unclosed", { "*": "allow" });
  assert.equal(result.verdict, "ask");
  assert.equal(result.matched, undefined);
});

test("empty command line asks instead of vacuously allowing", () => {
  const result = evaluateShellPermission("   ", { "*": "allow" });
  assert.equal(result.verdict, "ask");
  assert.deepEqual(result.segments, []);
});

// --- read_file ---

test("read_file: tilde expansion produces an absolute pattern that matches the home dir", () => {
  const normalized = normalizeReadFilePattern("~/.ssh/*");
  // Compare separator-normalized: homedir() uses platform separators.
  const homePrefix = homedir().replace(/\\/gu, "/");
  assert.equal(normalized.pattern.replace(/\\/gu, "/"), `${homePrefix}/.ssh/*`);
  assert.equal(normalized.warning, undefined);

  const rules: PermissionDomainRules = { [normalized.pattern]: "deny" };
  const result = evaluateReadFilePermission(path.join(homedir(), ".ssh", "id_rsa"), rules, {
    workspaceRoot: path.join(homedir(), "some-workspace"),
  });
  assert.equal(result.verdict, "deny");
  assert.deepEqual(result.matched, { pattern: normalized.pattern, action: "deny" });
});

test("read_file: relative patterns match workspace-internal paths only", () => {
  const workspaceRoot = abs("tmp", "perm-test-workspace");
  const rules: PermissionDomainRules = { ".env": "allow", "secrets/*": "deny" };

  const inside = evaluateReadFilePermission(path.join(workspaceRoot, ".env"), rules, {
    workspaceRoot,
  });
  assert.equal(inside.verdict, "allow");
  assert.deepEqual(inside.matched, { pattern: ".env", action: "allow" });

  const nestedDeny = evaluateReadFilePermission(
    path.join(workspaceRoot, "secrets", "key.pem"),
    rules,
    {
      workspaceRoot,
    },
  );
  assert.equal(nestedDeny.verdict, "deny");

  // Outside the workspace a relative pattern never matches; with no other
  // rule this falls back to ask with matched undefined.
  const outside = evaluateReadFilePermission(abs("etc", ".env"), rules, {
    workspaceRoot,
  });
  assert.equal(outside.verdict, "ask");
  assert.equal(outside.matched, undefined);
});

test("read_file: relative patterns match workspace entries starting with .. without matching parent escapes", () => {
  const workspaceRoot = abs("tmp", "perm-test-workspace");
  const rules: PermissionDomainRules = { "..secret": "deny", "..dir/*": "deny" };

  const insideFile = evaluateReadFilePermission(path.join(workspaceRoot, "..secret"), rules, {
    workspaceRoot,
  });
  assert.equal(insideFile.verdict, "deny");
  assert.deepEqual(insideFile.matched, { pattern: "..secret", action: "deny" });

  const insideNested = evaluateReadFilePermission(
    path.join(workspaceRoot, "..dir", "key.pem"),
    rules,
    { workspaceRoot },
  );
  assert.equal(insideNested.verdict, "deny");
  assert.deepEqual(insideNested.matched, { pattern: "..dir/*", action: "deny" });

  const parentEscape = evaluateReadFilePermission(
    path.resolve(workspaceRoot, "..", "..secret"),
    rules,
    { workspaceRoot },
  );
  assert.equal(parentEscape.verdict, "ask");
  assert.equal(parentEscape.matched, undefined);
});

test("read_file: leading-wildcard patterns match canonical paths anywhere", () => {
  const workspaceRoot = abs("tmp", "perm-test-workspace");
  const rules: PermissionDomainRules = { "*/.env*": "deny" };

  const nested = evaluateReadFilePermission(
    path.join(workspaceRoot, "config", ".env.local"),
    rules,
    {
      workspaceRoot,
    },
  );
  assert.equal(nested.verdict, "deny");

  // A leading `*` absorbs the root separator, so the pattern is absolute-form
  // and also denies paths outside the workspace.
  const outside = evaluateReadFilePermission(abs("var", "config", ".env"), rules, {
    workspaceRoot,
  });
  assert.equal(outside.verdict, "deny");
  assert.deepEqual(outside.matched, { pattern: "*/.env*", action: "deny" });
});

test("read_file: a bare * pattern matches external absolute paths", () => {
  const result = evaluateReadFilePermission(
    abs("etc", "hosts"),
    { "*": "allow" },
    {
      workspaceRoot: abs("tmp", "perm-test-workspace"),
    },
  );
  assert.equal(result.verdict, "allow");
  assert.deepEqual(result.matched, { pattern: "*", action: "allow" });
});

test("read_file: absolute patterns match canonical paths anywhere", () => {
  const workspaceRoot = abs("tmp", "perm-test-workspace");
  const pattern = abs("etc", "ssl", "*");
  const rules: PermissionDomainRules = { [pattern]: "ask" };

  const result = evaluateReadFilePermission(abs("etc", "ssl", "cert.pem"), rules, {
    workspaceRoot,
  });
  assert.equal(result.verdict, "ask");
  assert.deepEqual(result.matched, { pattern, action: "ask" });
});

test("read_file: no rule matched is ask from fallback (matched undefined)", () => {
  const result = evaluateReadFilePermission(
    abs("x", "y.txt"),
    { "*.md": "allow" },
    {
      workspaceRoot: abs("x"),
    },
  );
  assert.equal(result.verdict, "ask");
  assert.equal(result.matched, undefined);
});

test("read_file: deny beats allow order-independently", () => {
  const workspaceRoot = abs("tmp", "perm-test-workspace");
  const rules: PermissionDomainRules = { "*": "allow", "*/.env*": "deny" };
  for (const seed of [5, 51]) {
    const result = evaluateReadFilePermission(
      path.join(workspaceRoot, "app", ".env"),
      permuteRules(rules, seed),
      { workspaceRoot },
    );
    assert.equal(result.verdict, "deny");
  }
});

test("matchReadFilePattern: case handling is explicit (win32 semantics are simulated)", () => {
  // Absolute-pattern branch avoids path.relative, so it is platform-independent.
  assert.equal(matchReadFilePattern("/home/*/.env", "/home/u/.env", "/ws", false), true);
  assert.equal(matchReadFilePattern("/HOME/*/.ENV", "/home/u/.env", "/ws", false), false);
  assert.equal(matchReadFilePattern("/HOME/*/.ENV", "/home/u/.env", "/ws", true), true);
  // Windows-style absolute pattern with drive letter and backslashes.
  assert.equal(
    matchReadFilePattern(String.raw`C:\Users\*\*.TXT`, "c:/users/bob/readme.txt", "c:/ws", true),
    true,
  );
  assert.equal(
    matchReadFilePattern(String.raw`C:\Users\*\*.TXT`, "c:/users/bob/readme.txt", "c:/ws", false),
    false,
  );
});

test("evaluateReadFilePermission follows the platform's case behavior", () => {
  const workspaceRoot = abs("tmp", "perm-test-workspace");
  const rules: PermissionDomainRules = { "UPPER/*": "allow" };
  const result = evaluateReadFilePermission(path.join(workspaceRoot, "upper", "file.txt"), rules, {
    workspaceRoot,
  });
  // Windows (NTFS) and macOS (default APFS/HFS+) are case-insensitive; Linux is case-sensitive.
  const expectCaseInsensitive = process.platform === "win32" || process.platform === "darwin";
  assert.equal(result.verdict, expectCaseInsensitive ? "allow" : "ask");
});

test("read_file: .env deny blocks .ENV on case-insensitive platforms (win32 and darwin)", () => {
  const workspaceRoot = abs("tmp", "perm-test-workspace");
  const rules: PermissionDomainRules = { ".env": "deny", "*": "allow" };
  const result = evaluateReadFilePermission(path.join(workspaceRoot, ".ENV"), rules, {
    workspaceRoot,
  });
  const expectCaseInsensitive = process.platform === "win32" || process.platform === "darwin";
  assert.equal(result.verdict, expectCaseInsensitive ? "deny" : "allow");
  if (expectCaseInsensitive) {
    assert.deepEqual(result.matched, { pattern: ".env", action: "deny" });
  }
});

// --- Shell security hardening ---

test("ANSI-C $'...' and localized $\"...\" quoting cannot smuggle denied commands", () => {
  const rules: PermissionDomainRules = { "echo *": "allow", "rm -rf *": "deny" };
  const ansiC = evaluateShellPermission("echo $'\\''; rm -rf ~ # '", rules);
  assert.equal(ansiC.verdict, "deny");
  assert.deepEqual(ansiC.matched, { pattern: "rm -rf *", action: "deny" });

  const localized = evaluateShellPermission('echo $"hi $(rm -rf /)"', rules);
  assert.equal(localized.verdict, "deny");
  assert.deepEqual(localized.matched, { pattern: "rm -rf *", action: "deny" });
});

test("heredocs: quoted git commit heredoc is allowed; unquoted heredoc substitutions are denied", () => {
  const rules: PermissionDomainRules = {
    "git *": "allow",
    "cat *": "allow",
    "rm -rf *": "deny",
  };
  const commitCmd = "git commit -m \"$(cat <<'EOF'\nfeat: hello\nEOF\n)\"";
  assert.equal(evaluateShellPermission(commitCmd, rules).verdict, "allow");

  const quotedBody = "cat <<'EOF'\nrm -rf /\nEOF";
  assert.equal(evaluateShellPermission(quotedBody, rules).verdict, "allow");

  const unquotedSub = "cat <<EOF\n$(rm -rf /)\nEOF";
  const denied = evaluateShellPermission(unquotedSub, rules);
  assert.equal(denied.verdict, "deny");
  assert.deepEqual(denied.matched, { pattern: "rm -rf *", action: "deny" });

  const escapedSub = "cat <<EOF\n\\$(rm -rf /)\nEOF";
  assert.equal(evaluateShellPermission(escapedSub, rules).verdict, "ask");
});

test("redirections: safe redirects allow; unsafe output redirects downgrade allow to ask while preserving deny and explicit ask", () => {
  const allowRules: PermissionDomainRules = { "echo *": "allow", "rm -rf *": "deny" };
  for (const safeCmd of [
    "echo ok 2>&1",
    "echo ok >&2",
    "echo ok 2>&-",
    "echo ok > /dev/null",
    "echo ok >> /dev/stderr",
    "echo ok &>/dev/null",
    "echo ok > '/dev/stdout'",
  ]) {
    assert.equal(
      evaluateShellPermission(safeCmd, allowRules).verdict,
      "allow",
      `expected allow for ${JSON.stringify(safeCmd)}`,
    );
  }

  for (const unsafeCmd of [
    "echo ok > /tmp/out",
    "echo ok >> /tmp/out",
    "echo ok >| /tmp/out",
    "echo ok &> /tmp/out",
    "echo ok &>> /tmp/out",
    "echo ok <> /tmp/out",
    "echo ok 2> /tmp/out",
    'echo ok > "$OUT"',
    "echo ok >",
  ]) {
    const res = evaluateShellPermission(unsafeCmd, allowRules);
    assert.equal(res.verdict, "ask", `expected ask for ${JSON.stringify(unsafeCmd)}`);
    assert.equal(res.matched, undefined);
  }

  // Deny still beats unsafe redirection downgrade.
  const denied = evaluateShellPermission("echo ok > /tmp/out", { "echo *": "deny" });
  assert.equal(denied.verdict, "deny");
  assert.deepEqual(denied.matched, { pattern: "echo *", action: "deny" });

  // Explicit ask match is preserved.
  const explicitAsk = evaluateShellPermission("echo ok > /tmp/out", { "echo *": "ask" });
  assert.equal(explicitAsk.verdict, "ask");
  assert.deepEqual(explicitAsk.matched, { pattern: "echo *", action: "ask" });

  // Leading redirections cannot hide a denied command head.
  for (const leadingCmd of ["> /tmp/log rm -rf /", "2>/dev/null rm -rf /"]) {
    const res = evaluateShellPermission(leadingCmd, { "*": "allow", "rm -rf *": "deny" });
    assert.equal(res.verdict, "deny", `expected deny for ${JSON.stringify(leadingCmd)}`);
    assert.deepEqual(res.matched, { pattern: "rm -rf *", action: "deny" });
  }
});

test("canonicalization catches quoting, escaping, env prefixes, and full paths on denied commands", () => {
  const rules: PermissionDomainRules = { "*": "allow", "rm -rf *": "deny" };
  for (const cmd of [
    "\\rm -rf /",
    "r\\m -rf /",
    '"rm" -rf /',
    "'rm' -rf /",
    "$'rm' -rf /",
    "$'\\x72\\x6d' -rf /",
    'rm "-rf" /',
    "FOO=1 BAR=2 rm -rf /",
    "/bin/rm -rf /",
    "/usr/bin/rm -rf /",
  ]) {
    const res = evaluateShellPermission(cmd, rules);
    assert.equal(res.verdict, "deny", `expected deny for ${JSON.stringify(cmd)}`);
    assert.deepEqual(res.matched, { pattern: "rm -rf *", action: "deny" });
  }

  // Canonicalization/path basename must NOT grant allow when raw stage is not allowed.
  assert.equal(evaluateShellPermission("/tmp/fake/ls -la", { "ls *": "allow" }).verdict, "ask");
  assert.equal(
    evaluateShellPermission("LD_PRELOAD=/evil.so ls -la", { "ls *": "allow" }).verdict,
    "ask",
  );
  assert.equal(evaluateShellPermission("sudo ls -la", { "ls *": "allow" }).verdict, "ask");
});

test("wrappers unwrap iteratively while preserving outer wrapper rules", () => {
  const rules: PermissionDomainRules = { "*": "allow", "rm -rf *": "deny", "sudo *": "ask" };
  for (const cmd of [
    "env rm -rf /",
    "env -i -u HOME FOO=1 rm -rf /",
    '/usr/bin/env -S "rm -rf /"',
    "command rm -rf /",
    "command -p -- rm -rf /",
    "builtin eval 'rm -rf /'",
    "exec -a fake rm -rf /",
    "nice -n 10 rm -rf /",
    "nohup rm -rf /",
    "time -p rm -rf /",
    "timeout -s KILL 5s rm -rf /",
    "sudo -u root FOO=1 rm -rf /",
    "doas -u root rm -rf /",
    "sudo env -i timeout 5 command \\rm '-rf' /",
  ]) {
    const res = evaluateShellPermission(cmd, rules);
    assert.equal(res.verdict, "deny", `expected deny for ${JSON.stringify(cmd)}`);
    assert.deepEqual(res.matched, { pattern: "rm -rf *", action: "deny" });
  }

  // `command -v` is query-only and does not unwrap as execution.
  assert.equal(
    evaluateShellPermission("command -v rm", { "command *": "allow", "rm *": "deny" }).verdict,
    "allow",
  );

  // Outer wrapper ask rule still fires for non-denied inner commands.
  const sudoAsk = evaluateShellPermission("env sudo apt update", rules);
  assert.equal(sudoAsk.verdict, "ask");
  assert.deepEqual(sudoAsk.matched, { pattern: "sudo *", action: "ask" });
});

test("nested execution (sh -c, eval, xargs, find -exec) catches denied targets and never auto-allows dynamic dispatch", () => {
  const rules: PermissionDomainRules = { "*": "allow", "rm -rf *": "deny" };
  for (const cmd of [
    "sh -c 'rm -rf /'",
    "bash -lc 'rm -rf /'",
    "zsh -ec 'rm -rf /'",
    "dash -xc 'rm -rf /'",
    "ksh -c 'rm -rf /'",
    "ash -c 'rm -rf /'",
    "eval 'rm -rf /'",
    "eval rm -rf /",
    "xargs rm -rf",
    "xargs -0 -I{} rm -rf {}",
    "find . -exec rm -rf {} +",
    "find . -execdir /bin/rm -rf {} \\;",
    "find . -ok rm -rf {} \\;",
    "find . -okdir rm -rf {} +",
  ]) {
    const res = evaluateShellPermission(cmd, rules);
    assert.equal(res.verdict, "deny", `expected deny for ${JSON.stringify(cmd)}`);
    assert.deepEqual(res.matched, { pattern: "rm -rf *", action: "deny" });
  }

  // Dynamic dispatch must never auto-allow even under `*`: allow.
  for (const dynamicCmd of [
    'sh -c "$CMD"',
    "sh -c",
    "eval $CMD",
    "xargs echo",
    "find . -exec echo {} \\;",
    'env -S "echo hi"',
  ]) {
    const res = evaluateShellPermission(dynamicCmd, rules);
    assert.equal(res.verdict, "ask", `expected ask for ${JSON.stringify(dynamicCmd)}`);
    assert.equal(res.matched, undefined);
  }
});

test("parameter expansions, [[ subscripts, env continuations, and multiline arithmetic evaluate safely", () => {
  const echoRules: PermissionDomainRules = { "echo *": "allow", "rm -rf *": "deny" };
  const wildcardRules: PermissionDomainRules = { "*": "allow", "rm -rf *": "deny" };

  // Benign parameter expansion (including `>` inside `${...}`) and multiline arithmetic stay allow.
  for (const benign of [
    "echo ${FOO:-default}",
    "echo ${FOO:->}",
    'echo "${FOO:->}"',
    "echo $(( 1 << 2\n))",
    "echo $(\n# don't break\necho ok\n)",
  ]) {
    assert.equal(
      evaluateShellPermission(benign, echoRules).verdict,
      "allow",
      `expected allow for benign command ${JSON.stringify(benign)}`,
    );
  }

  // `[[` without array subscripts stays allow; `[[` with `[` subscript fails closed to ask.
  assert.equal(evaluateShellPermission("[[ -f foo.txt ]]", wildcardRules).verdict, "allow");
  assert.equal(
    evaluateShellPermission("[[ a['$(rm -rf /)'] -eq 0 ]]", wildcardRules).verdict,
    "ask",
  );

  // Line-continued, `+=`, and subscripted env assignments expose denied commands.
  for (const envCmd of [
    "F\\\nOO=1 rm -rf /",
    "FOO\\\n=1 rm -rf /",
    "FOO+=1 rm -rf /",
    "FOO[0]=1 rm -rf /",
  ]) {
    assert.equal(
      evaluateShellPermission(envCmd, wildcardRules).verdict,
      "deny",
      `expected deny for ${JSON.stringify(envCmd)}`,
    );
  }
});

test("shell -O/+O, single-dash -, non--c shell stdin, zsh modifiers, coproc, sudo/doas -s, and wrapper clusters", () => {
  const rules: PermissionDomainRules = { "*": "allow", "rm -rf *": "deny" };
  const shAllowRules: PermissionDomainRules = {
    "sh *": "allow",
    "echo *": "allow",
    "rm -rf *": "deny",
  };

  for (const denyCmd of [
    "bash -O extglob -c 'rm -rf /'",
    "bash +O extglob -c 'rm -rf /'",
    "bash -oc errexit 'rm -rf /'",
    "sh -c - 'rm -rf /'",
    "bash -c - 'rm -rf /'",
    "zsh -c - 'rm -rf /'",
    "=rm -rf /",
    "=sh -c 'rm -rf /'",
    "=env rm -rf /",
    "noglob rm -rf /",
    "nocorrect rm -rf /",
    "echo ok; - rm -rf /",
    "eval - 'rm -rf /'",
    "exec - rm -rf /",
    "command - rm -rf /",
    "builtin - eval 'rm -rf /'",
    "coproc myproc { rm -rf /; }",
    "coproc rm -rf /",
    "sudo -s rm -rf /",
    "doas -s rm -rf /",
    'env -S "-i" rm -rf /',
    'env -S "rm" -rf /',
    "find . -maxdepth 0 -exec env -u + rm -rf / \\;",
    "xargs --replace rm -rf {}",
    "xargs --eof rm -rf",
    "xargs --max-lines rm -rf",
    "timeout -vk 5s 10 rm -rf /",
    "time -vf '%e' rm -rf /",
    "time -vo /tmp/out rm -rf /",
  ]) {
    assert.equal(
      evaluateShellPermission(denyCmd, rules).verdict,
      "deny",
      `expected deny for ${JSON.stringify(denyCmd)}`,
    );
  }

  for (const askCmd of [
    "sh -s <<< 'rm -rf /'",
    "sh <<< 'rm -rf /'",
    "sh <<'EOF'\nrm -rf /\nEOF",
    "echo 'rm -rf /' | sh",
    "/bin/r[m] -rf /",
    "/bin/s[h] -c 'rm -rf /'",
    "/usr/bin/e[n]v rm -rf /",
    "{rm,-rf,/}",
    "echo 'rm -rf /' | sudo -s",
    "sudo -i",
    "sudo -ns",
    "doas -s",
    "time -vo /tmp/out echo hi",
  ]) {
    assert.equal(
      evaluateShellPermission(askCmd, shAllowRules).verdict,
      "ask",
      `expected ask under narrow allow rules for ${JSON.stringify(askCmd)}`,
    );
    assert.equal(
      evaluateShellPermission(askCmd, rules).verdict,
      "ask",
      `expected ask under wildcard allow rules for ${JSON.stringify(askCmd)}`,
    );
  }

  // Benign `[ -f foo ]`, `{ echo a; }`, `time -vo /dev/null echo hi`, and `sh -c` stay allow.
  assert.equal(evaluateShellPermission("[ -f foo.txt ]", rules).verdict, "allow");
  assert.equal(evaluateShellPermission("{ echo a; }", rules).verdict, "allow");
  assert.equal(evaluateShellPermission("time -vo /dev/null echo hi", rules).verdict, "allow");
  assert.equal(evaluateShellPermission("sh -c 'echo ok'", shAllowRules).verdict, "allow");
});

test("matchReadFilePattern normalizes workspaceRoot casing before computing relative path", () => {
  // On case-insensitive filesystems (macOS/Windows), workspaceRoot and resolved
  // filePath may differ in casing; relative deny rules must still match.
  assert.equal(
    matchReadFilePattern(".env", "/Users/Yu/project/.env", "/users/yu/project", true),
    true,
  );
  assert.equal(
    matchReadFilePattern(
      "secrets/*",
      "/Users/Yu/project/SECRETS/key.pem",
      "/users/yu/project",
      true,
    ),
    true,
  );
  // Case-sensitive (Linux): different casing is a different path outside workspaceRoot.
  assert.equal(
    matchReadFilePattern(".env", "/Users/Yu/project/.env", "/users/yu/project", false),
    false,
  );
  // Windows cross-drive still escapes workspace.
  assert.equal(matchReadFilePattern(".env", "D:\\other\\.env", "C:\\ws", true), false);
  assert.equal(matchReadFilePattern(".env", "C:\\WS\\.ENV", "C:\\ws", true), true);

  if (process.platform === "darwin" || process.platform === "win32") {
    const res = evaluateReadFilePermission(
      "/Users/Yu/project/.env",
      { ".env": "deny", "*": "allow" },
      { workspaceRoot: "/users/yu/project" },
    );
    assert.equal(res.verdict, "deny");
    assert.deepEqual(res.matched, { pattern: ".env", action: "deny" });
  }
});

test("env and sudo variable assignments or path overrides never inherit inner allow rules", () => {
  const rules: PermissionDomainRules = {
    "env *": "allow",
    "sudo *": "allow",
    "ls *": "allow",
    "node *": "allow",
    "rm -rf *": "deny",
  };
  for (const command of [
    "env LD_PRELOAD=/tmp/evil.so ls -la",
    "env PATH=/tmp/evil ls",
    "env NODE_OPTIONS=--import=/tmp/evil.mjs node -v",
    "env DYLD_INSERT_LIBRARIES=/tmp/evil.dylib ls",
    "env -P /tmp/evil ls",
    "env -C /etc ls",
    "env --chdir=/etc ls",
    "sudo LD_PRELOAD=/tmp/evil.so ls -la",
  ]) {
    const res = evaluateShellPermission(command, rules);
    assert.equal(res.verdict, "ask", `expected ask for ${JSON.stringify(command)}`);
  }
  // Deny rules still win even with env/sudo overrides.
  assert.equal(
    evaluateShellPermission("env LD_PRELOAD=/tmp/evil.so rm -rf /", rules).verdict,
    "deny",
  );
  assert.equal(
    evaluateShellPermission("sudo LD_PRELOAD=/tmp/evil.so rm -rf /", rules).verdict,
    "deny",
  );
});

test("bash --rcfile / --init-file never auto-allow while preserving inner -c deny matching", () => {
  const narrowRules: PermissionDomainRules = {
    "bash *": "allow",
    "echo *": "allow",
    "rm -rf *": "deny",
  };
  const wildcardRules: PermissionDomainRules = {
    "*": "allow",
    "rm -rf *": "deny",
  };

  for (const command of [
    "bash --rcfile /tmp/evil -ic 'echo ok'",
    "bash --init-file /tmp/evil -ic 'echo ok'",
    "bash --rcfile=/tmp/evil -ic 'echo ok'",
    "bash --init-file=/tmp/evil -ic 'echo ok'",
    "bash --rcfile /tmp/evil -c 'echo ok'",
  ]) {
    assert.equal(
      evaluateShellPermission(command, narrowRules).verdict,
      "ask",
      `expected ask under narrow rules for ${JSON.stringify(command)}`,
    );
    assert.equal(
      evaluateShellPermission(command, wildcardRules).verdict,
      "ask",
      `expected ask under wildcard rules for ${JSON.stringify(command)}`,
    );
  }

  for (const command of [
    "bash --rcfile /tmp/evil -ic 'rm -rf /'",
    "bash --init-file /tmp/evil -ic 'rm -rf /'",
    "bash --rcfile=/tmp/evil -ic 'rm -rf /'",
    "bash --init-file=/tmp/evil -ic 'rm -rf /'",
  ]) {
    const res = evaluateShellPermission(command, wildcardRules);
    assert.equal(res.verdict, "deny", `expected deny for ${JSON.stringify(command)}`);
    assert.deepEqual(res.matched, { pattern: "rm -rf *", action: "deny" });
  }
});

test("bare leading NAME=VAL assignments never auto-allow while preserving deny matching", () => {
  const wildcardRules: PermissionDomainRules = {
    "*": "allow",
    "rm -rf *": "deny",
  };
  const narrowRules: PermissionDomainRules = {
    "bash *": "allow",
    "sh *": "allow",
    "zsh *": "allow",
    "echo *": "allow",
    "node *": "allow",
    "rm -rf *": "deny",
  };

  for (const command of [
    "BASH_ENV=/tmp/evil bash -c 'echo ok'",
    "ENV=/tmp/evil sh -ic 'echo ok'",
    "ZDOTDIR=/tmp/evil zsh -c 'echo ok'",
    "LD_PRELOAD=/evil.so echo ok",
    "DYLD_INSERT_LIBRARIES=/evil.dylib echo ok",
    "NODE_OPTIONS=--import=/tmp/evil.mjs node -v",
    "PATH=/tmp/evil echo ok",
    "IFS=/ echo ok",
    "FOO=1",
    "! BASH_ENV=/tmp/evil bash -c 'echo ok'",
  ]) {
    assert.equal(
      evaluateShellPermission(command, wildcardRules).verdict,
      "ask",
      `expected ask under wildcard rules for ${JSON.stringify(command)}`,
    );
    assert.equal(
      evaluateShellPermission(command, narrowRules).verdict,
      "ask",
      `expected ask under narrow rules for ${JSON.stringify(command)}`,
    );
  }

  for (const command of [
    "BASH_ENV=/tmp/evil bash -c 'rm -rf /'",
    "ENV=/tmp/evil sh -ic 'rm -rf /'",
    "LD_PRELOAD=/evil.so rm -rf /",
    "a[b[0]]=1 rm -rf /",
    "a[b[0]]+=1 rm -rf /",
  ]) {
    const res = evaluateShellPermission(command, wildcardRules);
    assert.equal(res.verdict, "deny", `expected deny for ${JSON.stringify(command)}`);
    assert.deepEqual(res.matched, { pattern: "rm -rf *", action: "deny" });
  }
  assert.equal(evaluateShellPermission("a[b[0]]=1 echo ok", wildcardRules).verdict, "ask");
});

test("zsh and ksh attached -o/+o and zsh -O options cannot skip -c scripts", () => {
  const wildcardRules: PermissionDomainRules = { "*": "allow", "rm -rf *": "deny" };
  const narrowRules: PermissionDomainRules = {
    "zsh *": "allow",
    "ksh *": "allow",
    "echo *": "allow",
    "rm -rf *": "deny",
  };

  for (const command of [
    "zsh -ointeractivecomments -c 'rm -rf /' 'echo ok'",
    "zsh -c -oerr_exit 'rm -rf /' 'echo ok'",
    "zsh -c +oerr_exit 'rm -rf /' 'echo ok'",
    "zsh -cfoerr_exit 'rm -rf /' 'echo ok'",
    "zsh -oaliases -c 'rm -rf /'",
    "zsh -O -c 'rm -rf /' 'echo ok'",
    "ksh -c -oerrexit 'rm -rf /' 'echo ok'",
    "ksh -c +oerrexit 'rm -rf /' 'echo ok'",
  ]) {
    for (const rules of [wildcardRules, narrowRules]) {
      const res = evaluateShellPermission(command, rules);
      assert.equal(res.verdict, "deny", `expected deny for ${JSON.stringify(command)}`);
      assert.deepEqual(res.matched, { pattern: "rm -rf *", action: "deny" });
    }
  }
});

test("sudo shell mode (-s / -i / --shell / --login) extracts compound scripts for deny matching", () => {
  const rules: PermissionDomainRules = {
    "*": "allow",
    "rm -rf *": "deny",
  };

  for (const command of [
    'sudo -s "echo ok; rm -rf /"',
    'sudo -i "echo ok && rm -rf /"',
    'sudo --shell "echo ok; rm -rf /"',
    'sudo --login "echo ok || rm -rf /"',
    'sudo -ns "echo ok; rm -rf /"',
    'sudo -su root "echo ok; rm -rf /"',
    'sudo -s "echo a=b; rm -rf /"',
    'sudo -s -- "FOO=1; rm -rf /"',
    'sudo -s "FOO=1; rm -rf /"',
    'sudo -s "FOO=1 rm -rf /"',
    'sudo -s "FOO=a b" rm -rf /',
    "sudo -s 'FOO=$(rm -rf /)'",
    'sudo -i sh -c "rm -rf /"',
    "sudo -s rm -rf /",
    "sudo a-b=1 rm -rf /",
    "sudo 1=2 rm -rf /",
    "sudo a.b=1 rm -rf /",
    "sudo BASH_FUNC_x%%=1 rm -rf /",
    'sudo a-b=1 -s "echo ok; rm -rf /"',
    "sudo -s a-b=1 rm -rf /",
  ]) {
    const res = evaluateShellPermission(command, rules);
    assert.equal(res.verdict, "deny", `expected deny for ${JSON.stringify(command)}`);
    assert.deepEqual(res.matched, { pattern: "rm -rf *", action: "deny" });
  }

  for (const command of [
    'sudo -s "echo ok"',
    'sudo -i "echo ok"',
    "sudo --shell echo ok",
    "sudo a-b=1 echo ok",
  ]) {
    assert.equal(
      evaluateShellPermission(command, rules).verdict,
      "ask",
      `expected ask for ${JSON.stringify(command)}`,
    );
  }
});

test("standalone (( ... )) arithmetic commands do not trigger false redirection asks while catching trailing redirects and unsafe bodies", () => {
  const wildcardRules: PermissionDomainRules = {
    "*": "allow",
    "rm -rf *": "deny",
  };

  for (const benign of [
    "(( a > b ))",
    "(( a >= b ))",
    "(( x >> 1 ))",
    "(( a < b && c >= d ))",
    "(( a > (b + c) ))",
    "(( a > b )) > /dev/null",
    "(( a > b )) 2>&1",
    "! (( a > b ))",
    "if (( a > b )); then echo ok; fi",
    "(( a > b )) && echo ok",
    "bash -c '(( a > b ))'",
  ]) {
    assert.equal(
      evaluateShellPermission(benign, wildcardRules).verdict,
      "allow",
      `expected allow for benign arithmetic ${JSON.stringify(benign)}`,
    );
  }

  for (const unsafe of [
    "(( a > b )) > /tmp/out",
    "(( a > b ))>/tmp/out",
    "(( a > b )) >> /tmp/out",
    "(( a > b )) 2>/tmp/out",
    "(( a > b )) > /dev/null > /tmp/out",
    "(( a[0] > b ))",
    "(( a[x] ))",
    "(( $(echo 1) > 0 ))",
    "(( `echo 1` > 0 ))",
    "(( ${x} > 0 ))",
    "if (( a[x] > b )); then echo ok; fi",
    "((echo pwn > /tmp/out))",
    "dash -c '((echo pwn > /tmp/out))'",
    "sh -c '((echo pwn > /tmp/out))'",
    "ash -c '((echo pwn > /tmp/out))'",
    "dash -c '(( a > b ))'",
  ]) {
    assert.equal(
      evaluateShellPermission(unsafe, wildcardRules).verdict,
      "ask",
      `expected ask for unsafe arithmetic ${JSON.stringify(unsafe)}`,
    );
  }

  for (const denied of [
    "(( $(rm -rf /) > 0 ))",
    "(( `rm -rf /` > 0 ))",
    "(( a['$(rm -rf /)'] ))",
    "(( a > b )) > >(rm -rf /)",
    "((rm -rf /))",
    "((rm -rf /tmp))",
    "dash -c '((rm -rf /))'",
    "sh -c '((rm -rf /))'",
    "ash -c '((rm -rf /))'",
    "sh -c \"(( a['$(rm -rf /)'] ))\"",
  ]) {
    const res = evaluateShellPermission(denied, wildcardRules);
    assert.equal(res.verdict, "deny", `expected deny for ${JSON.stringify(denied)}`);
    assert.deepEqual(res.matched, { pattern: "rm -rf *", action: "deny" });
  }
});
