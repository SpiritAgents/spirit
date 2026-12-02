const JS_RESERVED_WORDS = new Set([
  "await",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "debugger",
  "default",
  "delete",
  "do",
  "else",
  "enum",
  "export",
  "extends",
  "false",
  "finally",
  "for",
  "function",
  "if",
  "implements",
  "import",
  "in",
  "instanceof",
  "interface",
  "let",
  "new",
  "null",
  "package",
  "private",
  "protected",
  "public",
  "return",
  "static",
  "super",
  "switch",
  "this",
  "throw",
  "true",
  "try",
  "typeof",
  "var",
  "void",
  "while",
  "with",
  "yield",
]);

export const DEFAULT_MAX_BOUNDARY_DEPTH = 32;
export const DEFAULT_MAX_BOUNDARY_BYTES = 4 * 1024 * 1024;

export function normalizeJsIdentifier(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    return "_";
  }
  let normalized = trimmed.replace(/[^A-Za-z0-9_$]+/gu, "_").replace(/^_+|_+$/gu, "");
  if (!normalized) {
    normalized = "_";
  }
  if (/^[0-9]/u.test(normalized) || JS_RESERVED_WORDS.has(normalized)) {
    normalized = `_${normalized}`;
  }
  return normalized;
}

/**
 * Splits a namespaced tool name on dots into nested path segments (`tabs.open` → `tabs`, `open`),
 * so `tools.browser.tabs.open` mirrors the tool's own naming. Names with an empty segment, or
 * top-level tools, stay a single segment.
 */
function rawToolSegments(namespace: string | undefined, toolName: string): string[] {
  if (!namespace?.trim()) {
    return [toolName];
  }
  const segments = toolName.split(".");
  return segments.length > 1 && segments.every((segment) => segment.trim().length > 0)
    ? segments
    : [toolName];
}

export function buildToolJsPath(
  namespace: string | undefined,
  toolName: string,
): {
  jsPath: string;
  namespaceIdent?: string;
  toolIdent: string;
} {
  const segments = rawToolSegments(namespace, toolName).map(normalizeJsIdentifier);
  const toolIdent = segments[segments.length - 1]!;
  if (!namespace || !namespace.trim()) {
    return {
      jsPath: toolIdent,
      toolIdent,
    };
  }
  const namespaceIdent = normalizeJsIdentifier(namespace);
  return {
    jsPath: [namespaceIdent, ...segments].join("."),
    namespaceIdent,
    toolIdent,
  };
}

/** A path is taken when it is used, or when it would be both a callable and a namespace object. */
function isToolJsPathTaken(candidate: string, usedPaths: ReadonlySet<string>): boolean {
  if (usedPaths.has(candidate)) {
    return true;
  }
  for (const used of usedPaths) {
    if (used.startsWith(`${candidate}.`) || candidate.startsWith(`${used}.`)) {
      return true;
    }
  }
  return false;
}

export function allocateUniqueToolJsPath(
  namespace: string | undefined,
  toolName: string,
  usedPaths: Set<string>,
  reservedRootKeys?: ReadonlySet<string>,
): {
  jsPath: string;
  namespaceIdent?: string;
  toolIdent: string;
  /** Raw last path segment, set when normalization changed it and no suffix was needed. */
  rawAlias?: string;
  collided: boolean;
} {
  const base = buildToolJsPath(namespace, toolName);
  let namespaceIdent = base.namespaceIdent;
  let namespaceCollided = false;
  if (namespaceIdent !== undefined && reservedRootKeys?.has(namespaceIdent)) {
    namespaceCollided = true;
    let nsSuffix = 2;
    while (reservedRootKeys.has(`${namespaceIdent}_${nsSuffix}`)) {
      nsSuffix += 1;
    }
    namespaceIdent = `${namespaceIdent}_${nsSuffix}`;
  }

  const prefix = namespaceIdent ? `${namespaceIdent}.` : "";
  const nestedSegments = rawToolSegments(namespace, toolName);
  const nestedPath = `${prefix}${base.jsPath.slice(base.jsPath.indexOf(".") + 1)}`;
  if (namespaceIdent !== undefined && !isToolJsPathTaken(nestedPath, usedPaths)) {
    usedPaths.add(nestedPath);
    const rawLast = nestedSegments[nestedSegments.length - 1]!;
    return {
      jsPath: nestedPath,
      namespaceIdent,
      toolIdent: base.toolIdent,
      ...(!namespaceCollided && rawLast !== base.toolIdent ? { rawAlias: rawLast } : {}),
      collided: namespaceCollided,
    };
  }

  // A nested path that clashes with another tool falls back to one flat segment.
  const flatIdent = normalizeJsIdentifier(toolName);
  const flatPath = `${prefix}${flatIdent}`;
  const nestedClash = namespaceIdent !== undefined && nestedSegments.length > 1;
  if (!isToolJsPathTaken(flatPath, usedPaths)) {
    usedPaths.add(flatPath);
    const collided = namespaceCollided || nestedClash;
    return {
      jsPath: flatPath,
      ...(namespaceIdent !== undefined ? { namespaceIdent } : {}),
      toolIdent: flatIdent,
      ...(!collided && flatIdent !== toolName ? { rawAlias: toolName } : {}),
      collided,
    };
  }

  let suffix = 2;
  while (true) {
    const candidateToolIdent = `${flatIdent}_${suffix}`;
    const candidatePath = `${prefix}${candidateToolIdent}`;
    if (!isToolJsPathTaken(candidatePath, usedPaths)) {
      usedPaths.add(candidatePath);
      return {
        jsPath: candidatePath,
        ...(namespaceIdent !== undefined ? { namespaceIdent } : {}),
        toolIdent: candidateToolIdent,
        collided: true,
      };
    }
    suffix += 1;
  }
}

export function stripToolsPrefix(name: string): string {
  const trimmed = name.trim();
  if (trimmed.startsWith("tools.")) {
    return trimmed.slice("tools.".length);
  }
  return trimmed;
}

export function assertJsonBoundaryValue(
  value: unknown,
  options?: { maxDepth?: number; maxBytes?: number; label?: string },
): string {
  const maxDepth = options?.maxDepth ?? DEFAULT_MAX_BOUNDARY_DEPTH;
  const maxBytes = options?.maxBytes ?? DEFAULT_MAX_BOUNDARY_BYTES;
  const label = options?.label ?? "payload";

  validateBoundaryDepth(value, 0, maxDepth, label, new Set());
  const serialized = JSON.stringify(value ?? null);
  if (serialized === undefined) {
    return "null";
  }
  const byteLength = Buffer.byteLength(serialized, "utf8");
  if (byteLength > maxBytes) {
    throw new Error(
      `Code Mode ${label} exceeded boundary size limit (${byteLength} bytes > ${maxBytes} bytes).`,
    );
  }
  return serialized;
}

function validateBoundaryDepth(
  value: unknown,
  depth: number,
  maxDepth: number,
  label: string,
  ancestors: Set<object>,
): void {
  if (depth > maxDepth) {
    throw new Error(`Code Mode ${label} exceeded maximum nesting depth of ${maxDepth}.`);
  }
  if (value === null || typeof value !== "object") {
    return;
  }
  if (ancestors.has(value)) {
    throw new Error(`Code Mode ${label} contains a circular reference.`);
  }
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      for (const item of value) {
        validateBoundaryDepth(item, depth + 1, maxDepth, label, ancestors);
      }
      return;
    }
    for (const entryValue of Object.values(value)) {
      validateBoundaryDepth(entryValue, depth + 1, maxDepth, label, ancestors);
    }
  } finally {
    ancestors.delete(value);
  }
}

export function formatPropertyAccess(parent: string, key: string): string {
  if (/^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(key) && !JS_RESERVED_WORDS.has(key)) {
    return `${parent}.${key}`;
  }
  return `${parent}[${JSON.stringify(key)}]`;
}
