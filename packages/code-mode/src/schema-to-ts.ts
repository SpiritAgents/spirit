import { stripToolsPrefix } from "./identifier.js";
import type { CodeModeToolDescriptor } from "./types.js";

const MAX_SCHEMA_DEPTH = 6;
const MAX_COMMENT_CHARS = 512;

export function jsonSchemaToTypeScript(
  schema: Record<string, unknown> | undefined,
  indent = 0,
  depth = 0,
): string {
  if (!schema || typeof schema !== "object") {
    return "unknown";
  }
  if (depth >= MAX_SCHEMA_DEPTH) {
    return "unknown";
  }

  if ("const" in schema) {
    return JSON.stringify(schema.const);
  }

  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    return schema.enum.map((entry) => JSON.stringify(entry)).join(" | ");
  }

  if (Array.isArray(schema.anyOf) && schema.anyOf.length > 0) {
    return schema.anyOf
      .map((branch) =>
        isRecord(branch) ? jsonSchemaToTypeScript(branch, indent, depth + 1) : "unknown",
      )
      .join(" | ");
  }

  if (Array.isArray(schema.oneOf) && schema.oneOf.length > 0) {
    return schema.oneOf
      .map((branch) =>
        isRecord(branch) ? jsonSchemaToTypeScript(branch, indent, depth + 1) : "unknown",
      )
      .join(" | ");
  }

  if (Array.isArray(schema.allOf) && schema.allOf.length > 0) {
    return schema.allOf
      .map((branch) =>
        isRecord(branch) ? jsonSchemaToTypeScript(branch, indent, depth + 1) : "unknown",
      )
      .join(" & ");
  }

  const rawType = schema.type;
  if (Array.isArray(rawType)) {
    return rawType
      .map((entry) =>
        typeof entry === "string"
          ? jsonSchemaToTypeScript({ ...schema, type: entry }, indent, depth + 1)
          : "unknown",
      )
      .join(" | ");
  }

  if (rawType === "string") {
    return "string";
  }
  if (rawType === "number" || rawType === "integer") {
    return "number";
  }
  if (rawType === "boolean") {
    return "boolean";
  }
  if (rawType === "null") {
    return "null";
  }

  if (rawType === "array") {
    const itemType = isRecord(schema.items)
      ? jsonSchemaToTypeScript(schema.items, indent, depth + 1)
      : "unknown";
    if (itemType.includes("\n") || itemType.includes(" | ") || itemType.includes(" & ")) {
      return `Array<${itemType}>`;
    }
    return `${itemType}[]`;
  }

  if (rawType === "object" || isRecord(schema.properties)) {
    const properties = isRecord(schema.properties) ? schema.properties : undefined;
    const required = new Set(
      Array.isArray(schema.required)
        ? schema.required.filter((entry): entry is string => typeof entry === "string")
        : [],
    );

    if (!properties || Object.keys(properties).length === 0) {
      if (isRecord(schema.additionalProperties)) {
        const valueType = jsonSchemaToTypeScript(schema.additionalProperties, indent, depth + 1);
        return `Record<string, ${valueType}>`;
      }
      return "Record<string, unknown>";
    }

    const pad = "  ".repeat(indent + 1);
    const closingPad = "  ".repeat(indent);
    const lines: string[] = ["{"];

    for (const [key, propSchema] of Object.entries(properties)) {
      const propRecord = isRecord(propSchema) ? propSchema : undefined;
      const propType = jsonSchemaToTypeScript(propRecord, indent + 1, depth + 1);
      const optionalMark = required.has(key) ? "" : "?";
      const safeKey = /^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(key) ? key : JSON.stringify(key);
      const comment = formatInlineComment(propRecord);
      if (comment && !propType.includes("\n")) {
        lines.push(`${pad}${safeKey}${optionalMark}: ${propType}; // ${comment}`);
      } else if (comment) {
        lines.push(`${pad}// ${comment}`);
        lines.push(`${pad}${safeKey}${optionalMark}: ${propType};`);
      } else {
        lines.push(`${pad}${safeKey}${optionalMark}: ${propType};`);
      }
    }

    if (isRecord(schema.additionalProperties)) {
      const extraType = jsonSchemaToTypeScript(schema.additionalProperties, indent + 1, depth + 1);
      lines.push(`${pad}[key: string]: ${extraType};`);
    }

    lines.push(`${closingPad}}`);
    return lines.join("\n");
  }

  return "unknown";
}

export function compileToolTypeScriptSignature(
  tool: CodeModeToolDescriptor,
  options?: { includeExample?: boolean; includeDescription?: boolean },
): string {
  const includeDescription = options?.includeDescription ?? true;
  const includeExample = options?.includeExample ?? true;

  const inputType = jsonSchemaToTypeScript(tool.inputSchema, 0, 0);
  const outputType = tool.outputSchema
    ? jsonSchemaToTypeScript(tool.outputSchema, 0, 0)
    : "unknown";
  const hasProperties =
    isRecord(tool.inputSchema.properties) && Object.keys(tool.inputSchema.properties).length > 0;
  const hasRequired =
    Array.isArray(tool.inputSchema.required) && tool.inputSchema.required.length > 0;
  const inputParam = hasProperties
    ? `input${hasRequired ? "" : "?"}: ${inputType}`
    : "input?: Record<string, unknown>";

  const headerLines: string[] = [];
  if (includeDescription) {
    const desc = sanitizeSingleLine(tool.description, 280);
    const hint = formatAnnotationHint(tool);
    if (desc || hint) {
      headerLines.push("/**");
      if (desc) {
        headerLines.push(` * ${desc}`);
      }
      if (hint) {
        headerLines.push(` * ${hint}`);
      }
      headerLines.push(" */");
    }
  }

  const signature = `tools.${tool.jsPath}(${inputParam}): Promise<${outputType}>`;
  const parts = [...headerLines, signature];

  if (includeExample) {
    const exampleArgs = buildExampleArguments(tool.inputSchema);
    parts.push(`// Example: const result = await tools.${tool.jsPath}(${exampleArgs});`);
  }

  return parts.join("\n");
}

export function buildDescribePayload(
  tools: readonly CodeModeToolDescriptor[],
  query: string | readonly string[],
): string {
  const targets = Array.isArray(query) ? query : [query];
  const normalizedTargets = [
    ...new Set(
      targets
        .filter((entry): entry is string => typeof entry === "string")
        .map((entry) => stripToolsPrefix(entry))
        .filter((entry) => entry.length > 0),
    ),
  ];

  if (normalizedTargets.length === 0) {
    return "describe(name) expects a tool name, namespace, or array of tool names.";
  }

  const matchedTools: CodeModeToolDescriptor[] = [];
  const seenCanonical = new Set<string>();
  const missing: string[] = [];

  for (const { target, matches } of findMatchingTools(tools, normalizedTargets)) {
    if (matches.length === 0) {
      missing.push(target);
      continue;
    }
    for (const tool of matches) {
      if (!seenCanonical.has(tool.canonicalName)) {
        seenCanonical.add(tool.canonicalName);
        matchedTools.push(tool);
      }
    }
  }

  const sections: string[] = [];
  for (const tool of matchedTools) {
    sections.push(
      compileToolTypeScriptSignature(tool, { includeDescription: true, includeExample: true }),
    );
  }

  if (missing.length > 0) {
    const availablePaths = tools.map((tool) => tool.jsPath);
    const missingNotes = missing.map((name) => {
      const suggestions = findClosestMatches(name, availablePaths, 5);
      return suggestions.length > 0
        ? `Unknown tool or namespace "${name}". Did you mean: ${suggestions.join(", ")}?`
        : `Unknown tool or namespace "${name}".`;
    });
    sections.push(missingNotes.join("\n"));
  }

  return sections.join("\n\n");
}

export function buildExecuteToolDescription(
  nonLazyTools: readonly CodeModeToolDescriptor[],
  options?: { hasLazyTools?: boolean; includeBackgroundHint?: boolean },
): string {
  const lines: string[] = [
    "Execute JavaScript inside an isolated QuickJS WebAssembly sandbox to orchestrate tools with loops, conditionals, concurrency (Promise.all), and in-place filtering.",
    "",
    "Runtime rules:",
    "- Write plain JavaScript (no TypeScript syntax, no markdown fences). Top-level `await` and `return` are supported; always `return` the final value you want back (a single expression is also returned automatically).",
    "- `console.log`/`warn`/`error` output is captured and returned alongside the return value.",
    "- Every tool call is async and takes a single object argument: `await tools.<name>({ ... })` or `await tools.<namespace>.<tool>({ ... })`.",
    "- Failed tool calls reject with an `Error` (use `try`/`catch` or `Promise.allSettled` for calls that may fail). `tools.shell` resolves with `{ exitCode, output, ... }` even for non-zero exit codes.",
    "- Run independent calls concurrently with `await Promise.all([...])` or `await Promise.allSettled([...])`. Await all side-effecting promises before returning; unawaited calls are cancelled when the script exits.",
    "- Pure capability sandbox: no `fetch`, `fs`, `process`, `import`/`require`, or timers (`setTimeout`/`setInterval`). Only standard ECMAScript, `URL`/`URLSearchParams`, `TextEncoder`/`TextDecoder`, `atob`/`btoa`, `console`, `describe(...)`, and `tools` are available.",
    "- Calling a tool may trigger host approval; execution pauses cleanly until resolved.",
  ];

  if (options?.hasLazyTools) {
    lines.push(
      "- Dynamically loaded tools (MCP servers and built-in lazy tools listed in the system message) are NOT listed below. Call synchronous `describe(name)` or `describe([name1, name2])` (or `describe(namespace)`) inside `execute` to inspect their TypeScript signatures before calling them via `await tools.<path>(...)`.",
    );
  }

  if (options?.includeBackgroundHint) {
    lines.push(
      "- Long-running scripts automatically hand off to the background after `background.delay` seconds (default 30s) when `background.type` is true (default), archiving full output to a readable log file.",
    );
  }

  if (nonLazyTools.length > 0) {
    lines.push("");
    lines.push("Available non-lazy tools (`tools.*`):");
    lines.push("```ts");
    for (const tool of nonLazyTools) {
      lines.push(
        compileToolTypeScriptSignature(tool, {
          includeDescription: true,
          includeExample: false,
        }),
      );
      lines.push("");
    }
    if (lines[lines.length - 1] === "") {
      lines.pop();
    }
    lines.push("```");
  }

  return lines.join("\n");
}

function findMatchingTools(
  tools: readonly CodeModeToolDescriptor[],
  targets: readonly string[],
): { target: string; matches: CodeModeToolDescriptor[] }[] {
  const queries = targets.map((target) => {
    const lower = target.toLowerCase();
    return { target, lower, prefix: `${lower}.`, matches: [] as CodeModeToolDescriptor[] };
  });

  // Build each spelling once per tool, keeping catalog order within every target.
  for (const tool of tools) {
    const path = tool.jsPath.toLowerCase();
    const dotted = tool.namespace && `${tool.namespace}.${tool.toolName}`;
    const slashed = tool.namespace && `${tool.namespace}/${tool.toolName}`;
    for (const query of queries) {
      const { target } = query;
      if (
        path === query.lower ||
        tool.canonicalName === target ||
        tool.toolName === target ||
        tool.rawAlias === target ||
        dotted === target ||
        slashed === target
      ) {
        query.matches.push(tool);
      }
    }
  }

  // An exact match anywhere in the catalog takes priority over an entire namespace.
  const unmatched = queries.filter((query) => query.matches.length === 0);
  if (unmatched.length > 0) {
    for (const tool of tools) {
      const namespace = tool.namespace?.toLowerCase();
      const path = tool.jsPath.toLowerCase();
      for (const query of unmatched) {
        if (namespace === query.lower || path.startsWith(query.prefix)) {
          query.matches.push(tool);
        }
      }
    }
  }
  return queries;
}

function findClosestMatches(query: string, candidates: readonly string[], limit: number): string[] {
  const needle = query.toLowerCase();
  const tokens = needle.split(/[^a-z0-9]+/u).filter(Boolean);
  return candidates
    .map((candidate) => {
      const lower = candidate.toLowerCase();
      let score = 0;
      if (lower.includes(needle)) score += 10;
      for (const token of tokens) {
        if (lower.includes(token)) score += 3;
      }
      return { candidate, score };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.candidate.localeCompare(b.candidate))
    .slice(0, limit)
    .map((entry) => entry.candidate);
}

function buildExampleArguments(schema: Record<string, unknown>): string {
  const properties = isRecord(schema.properties) ? schema.properties : undefined;
  if (!properties || Object.keys(properties).length === 0) {
    return "{}";
  }
  const required = Array.isArray(schema.required)
    ? schema.required.filter((entry): entry is string => typeof entry === "string")
    : [];
  const keysToShow =
    required.length > 0 ? required.slice(0, 4) : Object.keys(properties).slice(0, 2);
  const fields = keysToShow.map((key) => {
    const prop = isRecord(properties[key]) ? properties[key] : undefined;
    const safeKey = /^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(key) ? key : JSON.stringify(key);
    return `${safeKey}: ${examplePlaceholderForSchema(prop)}`;
  });
  return `{ ${fields.join(", ")} }`;
}

function examplePlaceholderForSchema(schema: Record<string, unknown> | undefined): string {
  if (!schema) return "...";
  if ("const" in schema) return JSON.stringify(schema.const);
  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    return JSON.stringify(schema.enum[0]);
  }
  switch (schema.type) {
    case "string":
      return '"..."';
    case "number":
    case "integer":
      return "0";
    case "boolean":
      return "true";
    case "array":
      return "[]";
    case "object":
      return "{ ... }";
    default:
      return "...";
  }
}

function formatAnnotationHint(tool: CodeModeToolDescriptor): string | undefined {
  const annotations = tool.annotations;
  if (!annotations) return undefined;
  const tags: string[] = [];
  if (annotations.readOnlyHint === true) tags.push("read-only");
  if (annotations.destructiveHint === true) tags.push("destructive");
  if (annotations.idempotentHint === true) tags.push("idempotent");
  if (annotations.openWorldHint === false) tags.push("closed-world");
  if (tags.length === 0) return undefined;
  return `Hints: ${tags.join(", ")}`;
}

function formatInlineComment(schema: Record<string, unknown> | undefined): string | undefined {
  if (!schema) return undefined;
  const parts: string[] = [];
  if (typeof schema.description === "string" && schema.description.trim()) {
    parts.push(sanitizeSingleLine(schema.description, MAX_COMMENT_CHARS));
  }
  if (schema.default !== undefined) {
    parts.push(`default: ${JSON.stringify(schema.default)}`);
  }
  return parts.length > 0 ? parts.join(" | ") : undefined;
}

function sanitizeSingleLine(text: string, maxChars: number): string {
  const collapsed = text.replace(/\s+/gu, " ").trim();
  if (collapsed.length <= maxChars) {
    return collapsed;
  }
  return `${collapsed.slice(0, Math.max(maxChars - 1, 1))}…`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
