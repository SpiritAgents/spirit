import assert from "node:assert/strict";
import { describe, test } from "vitest";

import {
  buildDescribePayload,
  buildExecuteToolDescription,
  buildToolJsPath,
  compileToolTypeScriptSignature,
  executeCodeMode,
  type CodeModeToolDescriptor,
} from "./index.js";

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
});
