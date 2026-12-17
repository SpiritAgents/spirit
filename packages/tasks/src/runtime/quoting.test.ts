import assert from "node:assert/strict";
import { test } from "vitest";

import { buildShellCommandLine } from "./quoting.js";

test("strong quoting wraps only when needed and escapes inner double quotes", () => {
  assert.equal(buildShellCommandLine({ value: "make all", quoting: "strong" }, []), '"make all"');
  assert.equal(
    buildShellCommandLine({ value: 'say "hi"', quoting: "strong" }, []),
    '"say \\"hi\\""',
  );
  assert.equal(buildShellCommandLine({ value: "", quoting: "strong" }, []), '""');
});

test("weak quoting uses single quotes and the POSIX escaped-quote idiom", () => {
  assert.equal(buildShellCommandLine({ value: "make all", quoting: "weak" }, []), "'make all'");
  assert.equal(buildShellCommandLine({ value: "don't", quoting: "weak" }, []), "'don'\\''t'");
  assert.equal(buildShellCommandLine({ value: "", quoting: "weak" }, []), "''");
});

test("escape quoting backslashes whitespace and quote chars without wrapping", () => {
  assert.equal(buildShellCommandLine({ value: "make all", quoting: "escape" }, []), "make\\ all");
  assert.equal(
    buildShellCommandLine({ value: 'say "hi"', quoting: "escape" }, []),
    'say\\ \\"hi\\"',
  );
  assert.equal(buildShellCommandLine({ value: "plain", quoting: "escape" }, []), "plain");
  assert.equal(buildShellCommandLine({ value: "", quoting: "escape" }, []), '""');
});

test("mixed arg forms apply per-arg quoting", () => {
  assert.equal(
    buildShellCommandLine("run", [
      "plain",
      { value: "has space", quoting: "weak" },
      { value: "tab\there", quoting: "escape" },
      "",
    ]),
    "run plain 'has space' tab\\\there \"\"",
  );
});
