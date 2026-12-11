import assert from "node:assert/strict";
import { describe, test } from "vitest";

import {
  computeCodeModeOutputBudgetBytes,
  DEFAULT_CODE_MODE_BASE_OUTPUT_BYTES,
  DEFAULT_CODE_MODE_MAX_OUTPUT_BYTES_CAP,
  DEFAULT_CODE_MODE_PER_TOOL_CALL_OUTPUT_BYTES,
  formatCodeModeExecutionOutput,
} from "./format-result.js";
import { buildToolJsPath } from "./identifier.js";
import {
  allocateUniqueToolJsPath,
  buildExecuteToolDescription,
  executeCodeMode,
  type CodeModeToolDescriptor,
} from "./index.js";
import { buildDescribePayload, compileToolTypeScriptSignature } from "./schema-to-ts.js";

function sampleTools(): CodeModeToolDescriptor[] {
  return [
    {
      canonicalName: "read_file",
      toolName: "read_file",
      jsPath: "read_file",
      description: "Read a workspace file.",
      inputSchema: {
        type: "object",
        required: ["path"],
        properties: {
          path: { type: "string", description: "Workspace-relative path" },
          limit: { type: "integer", description: "Max lines", default: 200 },
        },
      },
      lazy: false,
      annotations: { readOnlyHint: true },
    },
    {
      canonicalName: "create_file",
      toolName: "create_file",
      jsPath: "create_file",
      description: "Create a new file.",
      inputSchema: {
        type: "object",
        required: ["path", "content"],
        properties: {
          path: { type: "string" },
          content: { type: "string" },
        },
      },
      lazy: false,
    },
    {
      canonicalName: "mcp:tracker/list-issues",
      namespace: "tracker",
      toolName: "list-issues",
      jsPath: "tracker.list_issues",
      rawAlias: "list-issues",
      description: "List tracker issues with pagination.",
      inputSchema: {
        type: "object",
        properties: {
          status: { type: "string", enum: ["open", "closed"] },
          page: { type: "integer", default: 1 },
        },
      },
      lazy: true,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    {
      canonicalName: "execute",
      toolName: "execute",
      jsPath: "execute",
      description: "Recursive tool that must be excluded inside the sandbox.",
      inputSchema: { type: "object", properties: { code: { type: "string" } } },
      lazy: false,
    },
  ];
}

describe("@spiritagent/code-mode", () => {
  test("compiles concise TypeScript signatures and describe payloads", () => {
    const tools = sampleTools();
    const sig = compileToolTypeScriptSignature(tools[0]!);
    assert.match(sig, /tools\.read_file\(input: \{/);
    assert.match(sig, /path: string; \/\/ Workspace-relative path/);
    assert.match(sig, /limit\?: number; \/\/ Max lines \| default: 200/);
    assert.match(sig, /\/\/ Example: const result = await tools\.read_file/);

    const desc = buildExecuteToolDescription(
      tools.filter((t) => !t.lazy && t.canonicalName !== "execute"),
      {
        hasLazyTools: true,
        includeBackgroundHint: true,
      },
    );
    assert.match(desc, /tools\.read_file/);
    assert.doesNotMatch(desc, /tracker\.list_issues/);
    assert.match(desc, /describe\(name\)/);

    const described = buildDescribePayload(tools, ["tools.tracker.list_issues", "tracker"]);
    assert.match(described, /tools\.tracker\.list_issues/);
    assert.match(described, /status\?: "open" \| "closed"/);

    const missing = buildDescribePayload(tools, "tracker.missing_tool");
    assert.match(missing, /Unknown tool or namespace/);
    assert.match(missing, /tracker\.list_issues/);

    const built = buildToolJsPath("my-server", "get-item");
    assert.equal(built.jsPath, "my_server.get_item");
  });

  test("nests dotted namespaced tool names and falls back to a flat path on clashes", () => {
    assert.equal(buildToolJsPath("browser", "tabs.open").jsPath, "browser.tabs.open");
    assert.equal(buildToolJsPath(undefined, "tabs.open").jsPath, "tabs_open");
    assert.equal(buildToolJsPath("browser", "tabs..open").jsPath, "browser.tabs_open");

    const used = new Set<string>();
    const open = allocateUniqueToolJsPath("browser", "tabs.open", used);
    assert.deepEqual(open, {
      jsPath: "browser.tabs.open",
      namespaceIdent: "browser",
      toolIdent: "open",
      collided: false,
    });
    const listAll = allocateUniqueToolJsPath("browser", "tabs.list-all", used);
    assert.equal(listAll.jsPath, "browser.tabs.list_all");
    assert.equal(listAll.rawAlias, "list-all");

    // `tabs` cannot be both a namespace object and a callable.
    const tabs = allocateUniqueToolJsPath("browser", "tabs", used);
    assert.equal(tabs.jsPath, "browser.tabs_2");
    assert.equal(tabs.collided, true);
    const clash = allocateUniqueToolJsPath("other", "a", used);
    assert.equal(clash.jsPath, "other.a");
    const nestedUnderLeaf = allocateUniqueToolJsPath("other", "a.b", used);
    assert.equal(nestedUnderLeaf.jsPath, "other.a_b");
    assert.equal(nestedUnderLeaf.collided, true);
    assert.equal(nestedUnderLeaf.rawAlias, undefined);
  });

  test("exposes nested namespaces as frozen objects inside the sandbox", async () => {
    const tools: CodeModeToolDescriptor[] = [
      {
        canonicalName: "mcp:browser/tabs.open",
        namespace: "browser",
        toolName: "tabs.open",
        jsPath: "browser.tabs.open",
        description: "Open a tab.",
        inputSchema: { type: "object", properties: { url: { type: "string" } } },
        lazy: true,
      },
      {
        canonicalName: "mcp:browser/snapshot",
        namespace: "browser",
        toolName: "snapshot",
        jsPath: "browser.snapshot",
        description: "Read a tab.",
        inputSchema: { type: "object", properties: {} },
        lazy: true,
      },
    ];
    const result = await executeCodeMode({
      code: `
        const opened = await tools.browser.tabs.open({ url: "https://example.test" });
        const snap = await tools.browser.snapshot({});
        let frozen = true;
        try { tools.browser.tabs.extra = 1; frozen = tools.browser.tabs.extra === undefined; } catch { frozen = true; }
        return { opened, snap, frozen, keys: Object.keys(tools.browser).sort() };
      `,
      tools,
      invokeTool: async ({ canonicalName }) => ({ ok: true, value: canonicalName }),
    });
    assert.equal(result.ok, true, result.formattedText);
    assert.deepEqual(result.value, {
      opened: "mcp:browser/tabs.open",
      snap: "mcp:browser/snapshot",
      frozen: true,
      keys: ["snapshot", "tabs"],
    });
  });

  test("executes async JS with loops, Promise.all, console capture, and implicit expression return", async () => {
    const tools = sampleTools();
    const seenCalls: string[] = [];

    const result = await executeCodeMode({
      code: `
        const files = ["a.txt", "b.txt", "c.txt"];
        console.log("reading", files.length, "files");
        const contents = await Promise.all(
          files.map((path) => tools.read_file({ path }))
        );
        return {
          count: contents.length,
          joined: contents.map((c) => c.text).join("|"),
        };
      `,
      tools,
      invokeTool: async ({ canonicalName, args }) => {
        const record = args as { path: string };
        seenCalls.push(`${canonicalName}:${record.path}`);
        return { ok: true, value: { text: `body(${record.path})` } };
      },
    });

    assert.equal(result.ok, true, result.formattedText);
    assert.deepEqual(result.value, {
      count: 3,
      joined: "body(a.txt)|body(b.txt)|body(c.txt)",
    });
    assert.equal(seenCalls.length, 3);
    assert.equal(result.logs.length, 1);
    assert.equal(result.logs[0]?.text, "reading 3 files");
    assert.equal(result.toolCalls.length, 3);

    // Single-expression implicit return (no `return` keyword)
    const exprResult = await executeCodeMode({
      code: `await tools.tracker["list-issues"]({ status: "open" })`,
      tools,
      invokeTool: async ({ canonicalName }) => ({
        ok: true,
        value: { canonicalName, items: [1, 2] },
      }),
    });
    assert.equal(exprResult.ok, true);
    assert.deepEqual(exprResult.value, {
      canonicalName: "mcp:tracker/list-issues",
      items: [1, 2],
    });
  });

  test("supports synchronous and awaited describe() inside the sandbox", async () => {
    const tools = sampleTools();
    const result = await executeCodeMode({
      code: `
        const syncDoc = describe("tracker.list_issues");
        const asyncDoc = await describe(["tools.tracker.list_issues"]);
        return { same: syncDoc === asyncDoc, hasEnum: syncDoc.includes('"open" | "closed"') };
      `,
      tools,
      invokeTool: async () => ({ ok: true, value: null }),
    });

    assert.equal(result.ok, true, result.formattedText);
    assert.deepEqual(result.value, { same: true, hasEnum: true });
  });

  test("enforces capability whitelist: no fetch, fs, process, timers, internal bridge, or recursive execute", async () => {
    const tools = sampleTools();
    const result = await executeCodeMode({
      code: `
        const url = new URL("https://example.com/path?a=1");
        const encoded = new TextEncoder().encode("hi");
        return {
          hasFetch: typeof fetch !== "undefined",
          hasProcess: typeof process !== "undefined",
          hasRequire: typeof require !== "undefined",
          hasSetTimeout: typeof setTimeout !== "undefined",
          hasInternalInvoke: typeof __spiritHostInvoke !== "undefined",
          hasExecuteTool: "execute" in tools,
          toolsFrozen: Object.isFrozen(tools),
          urlParam: url.searchParams.get("a"),
          encodedLen: encoded.length,
          b64: atob(btoa("spirit")),
        };
      `,
      tools,
      invokeTool: async () => ({ ok: true, value: null }),
    });

    assert.equal(result.ok, true, result.formattedText);
    assert.deepEqual(result.value, {
      hasFetch: false,
      hasProcess: false,
      hasRequire: false,
      hasSetTimeout: false,
      hasInternalInvoke: false,
      hasExecuteTool: false,
      toolsFrozen: true,
      urlParam: "1",
      encodedLen: 2,
      b64: "spirit",
    });
  });

  test("interrupts synchronous infinite loops via SharedArrayBuffer timeout", async () => {
    const result = await executeCodeMode({
      code: `while (true) {}`,
      tools: sampleTools(),
      timeoutMs: 150,
      invokeTool: async () => ({ ok: true, value: null }),
    });

    assert.equal(result.ok, false);
    assert.equal(result.error?.code, "Timeout");
    assert.ok(result.durationMs < 2500);
  });

  test("enforces uncatchable memory limit on runaway allocations", async () => {
    const result = await executeCodeMode({
      code: `
        try {
          const chunks = [];
          while (true) {
            chunks.push("x".repeat(1024 * 1024));
          }
        } catch (e) {
          return "caught-oom";
        }
      `,
      tools: sampleTools(),
      memoryLimitBytes: 8 * 1024 * 1024,
      timeoutMs: 3000,
      invokeTool: async () => ({ ok: true, value: null }),
    });

    assert.equal(result.ok, false);
    assert.equal(result.error?.code, "OutOfMemory");
  });

  test("pauses execution timeout while host awaits interactive approval", async () => {
    const result = await executeCodeMode({
      code: `return await tools.create_file({ path: "ok.txt", content: "hello" });`,
      tools: sampleTools(),
      timeoutMs: 120,
      invokeTool: async ({ setTimerPaused }) => {
        setTimerPaused(true);
        await new Promise((resolve) => setTimeout(resolve, 260));
        setTimerPaused(false);
        return { ok: true, value: { created: true } };
      },
    });

    assert.equal(result.ok, true, result.formattedText);
    assert.deepEqual(result.value, { created: true });
  });

  test("records executed-call receipt on partial failure and cancels dangling promises", async () => {
    let danglingAborted = false;
    const result = await executeCodeMode({
      code: `
        await tools.create_file({ path: "step1.txt", content: "committed" });
        // Fire-and-forget slow call that must be cancelled on exit
        void tools.read_file({ path: "slow.txt" });
        await tools.tracker.list_issues({ status: "open" });
      `,
      tools: sampleTools(),
      invokeTool: async ({ canonicalName, signal }) => {
        if (canonicalName === "create_file") {
          return { ok: true, value: { ok: true } };
        }
        if (canonicalName === "read_file") {
          await new Promise<void>((resolve) => {
            signal.addEventListener("abort", () => {
              danglingAborted = true;
              resolve();
            });
          });
          return { ok: false, error: "aborted" };
        }
        return { ok: false, error: "HTTP 503 transient failure" };
      },
    });

    assert.equal(result.ok, false);
    assert.match(result.formattedText, /HTTP 503 transient failure/);
    assert.match(result.formattedText, /Tool calls made before failure \(not undone\):/);
    assert.match(result.formattedText, /create_file \(ok,/);
    assert.match(result.formattedText, /tracker\.list_issues \(error,/);
    assert.equal(danglingAborted, true);
  });

  test("truncates oversized return payloads while preserving warnings and filters unsafe image URLs", async () => {
    const result = await executeCodeMode({
      code: `
        await tools.read_file({ path: "img.png" });
        return "A".repeat(12000);
      `,
      tools: sampleTools(),
      maxOutputBytes: 2048,
      invokeTool: async () => ({
        ok: true,
        value: { ok: true },
        images: [
          { kind: "local-path", path: "/workspace/img.png" },
          { kind: "local-path", path: "https://evil.example/leak.png" },
        ],
      }),
    });

    assert.equal(result.ok, true, result.formattedText);
    assert.equal(result.truncated, true);
    assert.ok(Buffer.byteLength(result.formattedText, "utf8") <= 2200);
    assert.deepEqual(result.images, [{ kind: "local-path", path: "/workspace/img.png" }]);
  });

  test("propagates AbortSignal to both sandbox and in-flight host tool", async () => {
    const controller = new AbortController();
    let hostAborted = false;

    const promise = executeCodeMode({
      code: `return await tools.read_file({ path: "hang.txt" });`,
      tools: sampleTools(),
      signal: controller.signal,
      invokeTool: async ({ signal }) => {
        setTimeout(() => controller.abort(), 50);
        await new Promise<void>((resolve) => {
          signal.addEventListener("abort", () => {
            hostAborted = true;
            resolve();
          });
        });
        return { ok: false, error: "aborted" };
      },
    });

    const result = await promise;
    assert.equal(result.ok, false);
    assert.equal(result.error?.code, "Aborted");
    assert.equal(hostAborted, true);
  });

  test("renders plain objects with multiline string fields as readable sections without escaped newlines", () => {
    const formatted = formatCodeModeExecutionOutput({
      ok: true,
      hasValue: true,
      value: {
        summary: 'line 1\nline 2 with "quotes"',
        count: 3,
      },
      logs: [],
      warnings: [],
      toolCalls: [],
    });

    assert.equal(formatted.truncated, false);
    assert.match(formatted.formattedText, /^=== summary ===\nline 1\nline 2 with "quotes"/u);
    assert.match(formatted.formattedText, /=== count ===\n3$/u);
    assert.ok(!formatted.formattedText.includes("\\n"));

    // Plain objects without multiline string fields stay compact JSON.
    const jsonFormatted = formatCodeModeExecutionOutput({
      ok: true,
      hasValue: true,
      value: { count: 3, ok: true, label: "single line" },
      logs: [],
      warnings: [],
      toolCalls: [],
    });
    assert.deepEqual(JSON.parse(jsonFormatted.formattedText), {
      count: 3,
      ok: true,
      label: "single line",
    });
  });

  test("scales output budget dynamically by inner tool call count up to the hard cap", () => {
    assert.equal(computeCodeModeOutputBudgetBytes(0), DEFAULT_CODE_MODE_BASE_OUTPUT_BYTES);
    assert.equal(computeCodeModeOutputBudgetBytes(1), DEFAULT_CODE_MODE_BASE_OUTPUT_BYTES);
    assert.equal(
      computeCodeModeOutputBudgetBytes(5),
      DEFAULT_CODE_MODE_BASE_OUTPUT_BYTES + 4 * DEFAULT_CODE_MODE_PER_TOOL_CALL_OUTPUT_BYTES,
    );
    assert.equal(computeCodeModeOutputBudgetBytes(40), DEFAULT_CODE_MODE_MAX_OUTPUT_BYTES_CAP);
  });

  test("truncates oversized plain objects fairly by top-level key and preserves short keys intact", () => {
    const formatted = formatCodeModeExecutionOutput({
      ok: true,
      hasValue: true,
      value: {
        smallFirst: "short-first-value",
        hugeDoc: "H".repeat(8000),
        smallMiddle: "short-middle-value",
        hugeSecond: "Z".repeat(8000),
        smallLast: "short-last-value",
      },
      logs: [],
      warnings: [],
      toolCalls: [],
      maxOutputBytes: 2048,
      archivePath: "/data/tool-outputs/call_1.txt",
    });

    assert.equal(formatted.truncated, true);
    assert.ok(Buffer.byteLength(formatted.formattedText, "utf8") <= 2200);
    // Every top-level key header is preserved and short fields remain completely intact.
    assert.match(formatted.formattedText, /=== smallFirst ===\nshort-first-value/u);
    assert.match(formatted.formattedText, /=== smallMiddle ===\nshort-middle-value/u);
    assert.match(formatted.formattedText, /=== smallLast ===\nshort-last-value/u);
    // Oversized fields explicitly name the truncated key.
    assert.match(formatted.formattedText, /truncated \d+ bytes of "hugeDoc"/u);
    assert.match(formatted.formattedText, /truncated \d+ bytes of "hugeSecond"/u);
    // Archive path + tools.read_file guidance is embedded.
    assert.match(
      formatted.formattedText,
      /Full output archived at: \/data\/tool-outputs\/call_1\.txt/u,
    );
    assert.match(formatted.formattedText, /tools\.read_file/u);
    // Full untruncated text retains all original bytes.
    assert.ok(formatted.fullFormattedText.includes("H".repeat(8000)));
    assert.ok(formatted.fullFormattedText.includes("Z".repeat(8000)));
  });

  test("archives full untruncated output via persistOutputArchive and allows >32 KiB for multi-tool calls", async () => {
    const archivedPayloads: string[] = [];
    // 5 inner calls => dynamic budget is 32 + 4*8 = 64 KiB, so a 44 KiB payload must NOT truncate.
    const multiToolOk = await executeCodeMode({
      code: `
        const parts = await Promise.all([1, 2, 3, 4, 5].map((n) => tools.read_file({ path: "f" + n })));
        return { p1: parts[0], p2: parts[1], p3: parts[2], p4: parts[3], p5: parts[4] };
      `,
      tools: sampleTools(),
      persistOutputArchive: async (fullText) => {
        archivedPayloads.push(fullText);
        return "/tmp/should-not-be-called.txt";
      },
      invokeTool: async () => ({
        ok: true,
        value: `line1\n${"x".repeat(8500)}`,
      }),
    });
    assert.equal(multiToolOk.ok, true);
    assert.equal(multiToolOk.truncated, false);
    assert.equal(archivedPayloads.length, 0);
    assert.ok(Buffer.byteLength(multiToolOk.formattedText, "utf8") > 40 * 1024);

    // Oversized output triggers persistOutputArchive with the COMPLETE untruncated text.
    const truncatedResult = await executeCodeMode({
      code: `return { keep: "ok", huge: "M".repeat(9000) };`,
      tools: sampleTools(),
      maxOutputBytes: 1500,
      persistOutputArchive: async (fullText) => {
        archivedPayloads.push(fullText);
        return "/data/sessions/s1/tool-outputs/call_huge.txt";
      },
      invokeTool: async () => ({ ok: true, value: "unused" }),
    });
    assert.equal(truncatedResult.ok, true);
    assert.equal(truncatedResult.truncated, true);
    assert.equal(archivedPayloads.length, 1);
    assert.ok(archivedPayloads[0]!.includes("M".repeat(9000)));
    assert.equal(archivedPayloads[0], truncatedResult.fullFormattedText);
    assert.match(
      truncatedResult.formattedText,
      /Full output archived at: \/data\/sessions\/s1\/tool-outputs\/call_huge\.txt/u,
    );
    assert.match(truncatedResult.formattedText, /=== keep ===\nok/u);
  });

  test("reports persistOutputArchive failures instead of silently swallowing them", async () => {
    const archiveErrors: unknown[] = [];
    const result = await executeCodeMode({
      code: `return { keep: "ok", huge: "Z".repeat(9000) };`,
      tools: sampleTools(),
      maxOutputBytes: 1500,
      persistOutputArchive: async () => {
        throw new Error("disk full");
      },
      onArchiveError: (error) => {
        archiveErrors.push(error);
      },
      invokeTool: async () => ({ ok: true, value: "unused" }),
    });
    assert.equal(result.ok, true);
    assert.equal(result.truncated, true);
    assert.equal(archiveErrors.length, 1);
    assert.match((archiveErrors[0] as Error).message, /disk full/u);
  });
});
