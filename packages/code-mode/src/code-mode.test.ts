import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, test } from "vitest";

import { getCodeModeWorkerPoolStats, shutdownCodeModeWorkerPool } from "./executor.js";
import {
  computeCodeModeOutputBudgetBytes,
  DEFAULT_CODE_MODE_BASE_OUTPUT_BYTES,
  DEFAULT_CODE_MODE_MAX_OUTPUT_BYTES_CAP,
  formatCodeModeExecutionOutput,
  prepareCodeModeExecutionOutput,
} from "./format-result.js";
import { buildToolJsPath } from "./identifier.js";
import {
  allocateUniqueToolJsPath,
  executeCodeMode,
  ToolJsPathAllocator,
  type CodeModeToolDescriptor,
} from "./index.js";
import { buildDescribePayload, compileToolTypeScriptSignature } from "./schema-to-ts.js";

const execFileAsync = promisify(execFile);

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
    assert.match(result.formattedText, /create_file \(ok,/);
    assert.match(result.formattedText, /tracker\.list_issues \(error,/);
    assert.equal(danglingAborted, true);
  });

  test("attaches images in invocation order when parallel reads finish in reverse", async () => {
    let finishSecond!: () => void;
    const secondFinished = new Promise<void>((resolve) => {
      finishSecond = resolve;
    });
    const result = await executeCodeMode({
      code: `return await Promise.all(["first.jpg", "second.png"].map(path => tools.read_file({ path })));`,
      tools: sampleTools(),
      invokeTool: async ({ args }) => {
        const { path } = args as { path: string };
        if (path === "first.jpg") await secondFinished;
        return { ok: true, value: path, images: [{ kind: "local-path", path }] };
      },
      onToolCallEnd: finishSecond,
    });

    assert.equal(result.ok, true, result.formattedText);
    assert.deepEqual(result.value, ["first.jpg", "second.png"]);
    assert.deepEqual(result.images, [
      { kind: "local-path", path: "first.jpg" },
      { kind: "local-path", path: "second.png" },
    ]);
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

    const value = { count: 3, ok: true, label: "single line" };
    const jsonFormatted = formatCodeModeExecutionOutput({
      ok: true,
      hasValue: true,
      value,
      logs: [],
      warnings: [],
      toolCalls: [],
    });
    assert.deepEqual(JSON.parse(jsonFormatted.formattedText), value);
  });

  test("output budgets stay bounded for scripts with no calls or many calls", () => {
    assert.equal(computeCodeModeOutputBudgetBytes(0), DEFAULT_CODE_MODE_BASE_OUTPUT_BYTES);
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
    assert.match(formatted.formattedText, /=== smallFirst ===\nshort-first-value/u);
    assert.match(formatted.formattedText, /=== smallMiddle ===\nshort-middle-value/u);
    assert.match(formatted.formattedText, /=== smallLast ===\nshort-last-value/u);
    assert.match(formatted.formattedText, /truncated \d+ bytes of "hugeDoc"/u);
    assert.match(formatted.formattedText, /truncated \d+ bytes of "hugeSecond"/u);
    assert.match(
      formatted.formattedText,
      /Full output archived at: \/data\/tool-outputs\/call_1\.txt/u,
    );
    assert.match(formatted.formattedText, /tools\.read_file/u);
    assert.ok(formatted.fullFormattedText.includes("H".repeat(8000)));
    assert.ok(formatted.fullFormattedText.includes("Z".repeat(8000)));
  });

  test("keeps field order across a truncated object preview, omission notice and archive", () => {
    const keys = Array.from({ length: 30 }, (_, index) => `item${index}`);
    const value = Object.fromEntries(keys.map((key) => [key, { text: "文".repeat(80) }]));
    const result = formatCodeModeExecutionOutput({
      ok: true,
      hasValue: true,
      value,
      logs: [],
      warnings: [],
      toolCalls: [],
      maxOutputBytes: 1024,
    });

    const fields = [...result.formattedText.matchAll(/^=== (.+) ===$/gmu)];
    assert.deepEqual(
      fields.map((match) => match[1]),
      keys.slice(0, 4),
    );
    assert.ok(
      result.formattedText.endsWith(
        `[omitted keys (26): ${keys.slice(4, 24).join(", ")}, … (+6 more)]`,
      ),
    );
    assert.equal(result.fullFormattedText, JSON.stringify(value, null, 2));
  });

  test("archives full untruncated output via persistOutputArchive and allows >32 KiB for multi-tool calls", async () => {
    const archivedPayloads: string[] = [];
    const archivePath = "/data/sessions/s1/tool-outputs/call_huge.txt";
    const persistOutputArchive = async (fullText: string) => {
      archivedPayloads.push(fullText);
      return archivePath;
    };
    // The payload fits the expanded five-call budget but exceeds the single-call budget.
    const multiToolOk = await executeCodeMode({
      code: `
        const parts = await Promise.all([1, 2, 3, 4, 5].map((n) => tools.read_file({ path: "f" + n })));
        return { p1: parts[0], p2: parts[1], p3: parts[2], p4: parts[3], p5: parts[4] };
      `,
      tools: sampleTools(),
      persistOutputArchive,
      invokeTool: async () => ({
        ok: true,
        value: `line1\n${"x".repeat(8500)}`,
      }),
    });
    assert.equal(multiToolOk.ok, true);
    assert.equal(multiToolOk.truncated, false);
    assert.equal(archivedPayloads.length, 0);
    assert.ok(Buffer.byteLength(multiToolOk.formattedText, "utf8") > 40 * 1024);

    const truncatedResult = await executeCodeMode({
      code: `return { keep: "ok", huge: "M".repeat(9000) };`,
      tools: sampleTools(),
      maxOutputBytes: 1500,
      persistOutputArchive,
      invokeTool: async () => ({ ok: true, value: "unused" }),
    });
    assert.equal(truncatedResult.ok, true);
    assert.equal(truncatedResult.truncated, true);
    assert.equal(archivedPayloads.length, 1);
    assert.ok(archivedPayloads[0]!.includes("M".repeat(9000)));
    assert.equal(archivedPayloads[0], truncatedResult.fullFormattedText);
    assert.ok(truncatedResult.formattedText.includes(archivePath));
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

  test("reuses warm pooled workers across sequential runs while isolating VM state completely", async () => {
    await shutdownCodeModeWorkerPool();
    const tools = sampleTools();

    const first = await executeCodeMode({
      code: `
        globalThis.__leakedSecret = "run-1-secret";
        Object.prototype.__polluted = "bad";
        Array.prototype.__extra = 42;
        console.log("from-run-1");
        return { desc: describe("read_file").includes("tools.read_file"), ok: true };
      `,
      tools,
      invokeTool: async () => ({ ok: true, value: null }),
    });
    assert.equal(first.ok, true, first.formattedText);
    assert.deepEqual(first.value, { desc: true, ok: true });

    const statsAfterFirst = getCodeModeWorkerPoolStats();
    assert.equal(statsAfterFirst.idleCount, 1);

    const second = await executeCodeMode({
      code: `
        const doc = describe("tracker.list_issues");
        return {
          leaked: typeof globalThis.__leakedSecret,
          polluted: ({}).__polluted === undefined,
          arrayClean: ([]).__extra === undefined,
          hasEnum: doc.includes('"open" | "closed"'),
        };
      `,
      tools,
      invokeTool: async () => ({ ok: true, value: null }),
    });
    assert.equal(second.ok, true, second.formattedText);
    assert.deepEqual(second.value, {
      leaked: "undefined",
      polluted: true,
      arrayClean: true,
      hasEnum: true,
    });
    assert.equal(second.logs.length, 0);

    const statsAfterSecond = getCodeModeWorkerPoolStats();
    assert.equal(statsAfterSecond.totalSpawned, statsAfterFirst.totalSpawned);
    assert.equal(statsAfterSecond.totalReused, statsAfterFirst.totalReused + 1);
    assert.equal(statsAfterSecond.idleCount, 1);
  });

  test("retires workers on timeout, abort, and OOM and recovers cleanly on subsequent runs", async () => {
    await shutdownCodeModeWorkerPool();
    const tools = sampleTools();

    // Warm one worker so we verify retirement of an existing pooled worker.
    const warmup = await executeCodeMode({
      code: "return 42;",
      tools,
      invokeTool: async () => ({ ok: true, value: null }),
    });
    assert.equal(warmup.ok, true);

    const beforeTimeout = getCodeModeWorkerPoolStats();
    const timedOut = await executeCodeMode({
      code: `while (true) { describe("read_file"); }`,
      tools,
      timeoutMs: 120,
      invokeTool: async () => ({ ok: true, value: null }),
    });
    assert.equal(timedOut.ok, false);
    assert.equal(timedOut.error?.code, "Timeout");
    const afterTimeout = getCodeModeWorkerPoolStats();
    assert.equal(afterTimeout.totalRetired, beforeTimeout.totalRetired + 1);
    assert.equal(afterTimeout.idleCount, 0);

    const beforeOom = getCodeModeWorkerPoolStats();
    const oom = await executeCodeMode({
      code: `const a = []; while (true) { a.push("x".repeat(1024 * 1024)); }`,
      tools,
      memoryLimitBytes: 8 * 1024 * 1024,
      timeoutMs: 3000,
      invokeTool: async () => ({ ok: true, value: null }),
    });
    assert.equal(oom.ok, false);
    assert.equal(oom.error?.code, "OutOfMemory");
    const afterOom = getCodeModeWorkerPoolStats();
    assert.equal(afterOom.totalRetired, beforeOom.totalRetired + 1);
    assert.equal(afterOom.idleCount, 0);

    const beforeAbort = getCodeModeWorkerPoolStats();
    const controller = new AbortController();
    const aborted = await executeCodeMode({
      code: `return await tools.read_file({ path: "slow" });`,
      tools,
      signal: controller.signal,
      invokeTool: async ({ signal }) => {
        setTimeout(() => controller.abort(), 30);
        await new Promise<void>((resolve) => {
          signal.addEventListener("abort", () => resolve(), { once: true });
        });
        return { ok: false, error: "aborted" };
      },
    });
    assert.equal(aborted.ok, false);
    assert.equal(aborted.error?.code, "Aborted");
    const afterAbort = getCodeModeWorkerPoolStats();
    assert.equal(afterAbort.totalRetired, beforeAbort.totalRetired + 1);
    assert.equal(afterAbort.idleCount, 0);

    // Subsequent normal call succeeds and repopulates a fresh warm worker.
    const recovered = await executeCodeMode({
      code: `return await tools.read_file({ path: "ok.txt" });`,
      tools,
      invokeTool: async () => ({ ok: true, value: "recovered" }),
    });
    assert.equal(recovered.ok, true, recovered.formattedText);
    assert.equal(recovered.value, "recovered");
    assert.equal(getCodeModeWorkerPoolStats().idleCount, 1);
  });

  test("enforces boundary size limits on tool arguments and preserves UTF-8 emoji truncation", async () => {
    let invokeCount = 0;
    const rejected = await executeCodeMode({
      code: `return await tools.read_file({ path: "x".repeat(5000) });`,
      tools: sampleTools(),
      maxBoundaryPayloadBytes: 1024,
      invokeTool: async () => {
        invokeCount += 1;
        return { ok: true, value: "should-not-run" };
      },
    });
    assert.equal(rejected.ok, false);
    assert.equal(rejected.error?.code, "BoundaryViolation");
    assert.equal(invokeCount, 0);

    const emojiValue = `prefix-${"😀".repeat(1200)}-suffix`;
    const prepared = prepareCodeModeExecutionOutput({
      ok: true,
      hasValue: true,
      value: emojiValue,
      logs: [],
      warnings: [],
      toolCalls: [],
      maxOutputBytes: 1200,
    });
    assert.equal(prepared.truncated, true);
    const rendered = prepared.render("/tmp/example/archive.txt");
    const direct = formatCodeModeExecutionOutput({
      ok: true,
      hasValue: true,
      value: emojiValue,
      logs: [],
      warnings: [],
      toolCalls: [],
      maxOutputBytes: 1200,
      archivePath: "/tmp/example/archive.txt",
    });
    assert.equal(rendered.formattedText, direct.formattedText);
    assert.equal(rendered.fullFormattedText, direct.fullFormattedText);
    assert.equal(rendered.truncated, direct.truncated);
    // Ensure no split surrogate characters (U+FFFD replacement char) were introduced.
    assert.equal(rendered.formattedText.includes("\uFFFD"), false);
  });

  test("tracks prefix collisions across pre-populated, mutated, and large tool path sets", () => {
    const prePopulated = new Set<string>(["alpha.beta.gamma"]);
    const clashParent = allocateUniqueToolJsPath("alpha", "beta", prePopulated);
    assert.equal(clashParent.jsPath, "alpha.beta_2");
    assert.equal(clashParent.collided, true);

    // Clearing the Set externally must invalidate cached prefixes.
    prePopulated.clear();
    const afterClear = allocateUniqueToolJsPath("alpha", "beta", prePopulated);
    assert.equal(afterClear.jsPath, "alpha.beta");
    assert.equal(afterClear.collided, false);

    // Equal-size external delete + add mutations must also invalidate cached prefixes.
    const swapped = new Set<string>(["alpha.beta.gamma"]);
    assert.equal(allocateUniqueToolJsPath("alpha", "beta", swapped).jsPath, "alpha.beta_2");
    swapped.delete("alpha.beta.gamma");
    swapped.add("x.y.z");
    assert.equal(allocateUniqueToolJsPath("x", "y", swapped).jsPath, "x.y_2");
    assert.equal(allocateUniqueToolJsPath("alpha", "beta", swapped).jsPath, "alpha.beta");
    assert.deepEqual(swapped, new Set(["alpha.beta_2", "x.y.z", "x.y_2", "alpha.beta"]));

    // Verify allocateUniqueToolJsPath never monkey-patches caller Set instances.
    assert.equal(Object.hasOwn(swapped, "add"), false);
    assert.equal(Object.hasOwn(swapped, "delete"), false);
    assert.equal(Object.hasOwn(swapped, "clear"), false);

    // Allocate 500 tools across 20 namespaces via ToolJsPathAllocator with nested names and leaf clashes.
    const allocator = new ToolJsPathAllocator();
    const allocated: string[] = [];
    for (let ns = 0; ns < 20; ns += 1) {
      for (let i = 0; i < 25; i += 1) {
        const name = i % 5 === 0 ? `group.action_${i}` : i === 1 ? "group" : `tool_${i}`;
        const res = allocator.allocate(`server_${ns}`, name);
        allocated.push(res.jsPath);
      }
    }
    assert.equal(allocated.length, 500);
    assert.equal(allocator.size, 500);
    assert.equal(new Set(allocated).size, 500);
    // Verify no allocated path is a dot-prefix of any other allocated path.
    for (const candidate of allocated) {
      let dot = candidate.indexOf(".");
      while (dot !== -1) {
        assert.equal(allocator.has(candidate.slice(0, dot)), false);
        dot = candidate.indexOf(".", dot + 1);
      }
    }
  });

  test("settles orphaned tool promises before VM dispose so pooled workers stay reusable", async () => {
    await shutdownCodeModeWorkerPool();
    const tools = sampleTools();

    const first = await executeCodeMode({
      code: `
        void tools.read_file({ path: "unawaited.txt" });
        return "done-early";
      `,
      tools,
      invokeTool: async ({ signal }) => {
        await new Promise<void>((resolve) => {
          signal.addEventListener("abort", () => resolve(), { once: true });
        });
        return { ok: false, error: "aborted" };
      },
    });
    assert.equal(first.ok, true, first.formattedText);
    assert.equal(first.value, "done-early");
    assert.ok(first.warnings.some((warning) => /Cancelled 1 unawaited tool call/u.test(warning)));

    const statsAfterFirst = getCodeModeWorkerPoolStats();
    assert.equal(statsAfterFirst.idleCount, 1);

    const second = await executeCodeMode({
      code: `return 1 + 1;`,
      tools,
      invokeTool: async () => ({ ok: true, value: null }),
    });
    assert.equal(second.ok, true);
    assert.equal(second.value, 2);
    assert.equal(getCodeModeWorkerPoolStats().totalReused, statsAfterFirst.totalReused + 1);
  });

  test("unrefs idle pooled workers so Node processes exit cleanly without explicit shutdown", async () => {
    await shutdownCodeModeWorkerPool();
    assert.equal(getCodeModeWorkerPoolStats().idleCount, 0);

    const distEntryUrl = new URL("../dist/index.js", import.meta.url).href;
    const script = `
      import { executeCodeMode } from ${JSON.stringify(distEntryUrl)};
      const res = await executeCodeMode({
        code: "return 21 + 21;",
        tools: [],
        invokeTool: async () => ({ ok: true, value: null }),
      });
      if (!res.ok || res.value !== 42) {
        console.error("unexpected", res);
        process.exit(1);
      }
      console.log("EXITED_CLEANLY:" + res.value);
    `;
    const { stdout } = await execFileAsync(
      process.execPath,
      ["--input-type=module", "-e", script],
      {
        cwd: fileURLToPath(new URL("..", import.meta.url)),
        timeout: 10_000,
      },
    );
    assert.match(stdout, /EXITED_CLEANLY:42/u);
  });

  test("caps describe() target count/size and never resolves ok: true when aborted before describe()", async () => {
    const tools = sampleTools();

    const tooManyTargets = await executeCodeMode({
      code: `return describe(Array.from({ length: 100 }, (_, i) => "missing_" + i));`,
      tools,
      invokeTool: async () => ({ ok: true, value: null }),
    });
    assert.equal(tooManyTargets.ok, false);
    assert.match(tooManyTargets.formattedText, /at most 64 targets/u);

    const oversizedDescribe = await executeCodeMode({
      code: `return describe("x".repeat(80_000));`,
      tools,
      invokeTool: async () => ({ ok: true, value: null }),
    });
    assert.equal(oversizedDescribe.ok, false);
    assert.equal(oversizedDescribe.error?.code, "BoundaryViolation");

    // Aborting during a tool call followed by straight-line `return describe(...)` must settle
    // as Aborted, never ok: true with an empty string.
    const controller = new AbortController();
    const abortedThenDescribe = await executeCodeMode({
      code: `
        try {
          await tools.read_file({ path: "a.txt" });
        } catch {}
        return describe("read_file");
      `,
      tools,
      signal: controller.signal,
      invokeTool: async () => {
        controller.abort();
        return { ok: false, error: "aborted" };
      },
    });
    assert.equal(abortedThenDescribe.ok, false);
    assert.equal(abortedThenDescribe.error?.code, "Aborted");
  });
});
