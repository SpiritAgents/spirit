import type { CdpAXNode } from "./cdp.js";

export interface ElementRefTarget {
  backendNodeId: number;
  frameId: string;
}

const REF_PATTERN = /^e([1-9][0-9]*)$/u;

/**
 * Element refs for one tab document. A DOM node keeps its ref across snapshots, so a model can
 * reuse refs from an earlier snapshot of the same document; navigation resets them.
 */
export class ElementRefs {
  private readonly byNode = new Map<string, string>();
  private readonly byRef = new Map<string, ElementRefTarget>();
  private nextIndex = 1;

  peek(target: ElementRefTarget): string | undefined {
    const key = `${target.frameId}\u0000${target.backendNodeId}`;
    return this.byNode.get(key);
  }

  refFor(target: ElementRefTarget): string {
    const key = `${target.frameId}\u0000${target.backendNodeId}`;
    const existing = this.byNode.get(key);
    if (existing) {
      return existing;
    }
    const ref = `e${this.nextIndex++}`;
    this.byNode.set(key, ref);
    this.byRef.set(ref, target);
    return ref;
  }

  resolve(ref: string): ElementRefTarget | undefined {
    const match = REF_PATTERN.exec(ref.trim());
    return match ? this.byRef.get(`e${match[1]}`) : undefined;
  }

  reset(): void {
    this.byNode.clear();
    this.byRef.clear();
    this.nextIndex = 1;
  }
}

const INTERACTIVE_ROLES = new Set([
  "button",
  "checkbox",
  "combobox",
  "link",
  "listbox",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "option",
  "radio",
  "scrollbar",
  "searchbox",
  "slider",
  "spinbutton",
  "switch",
  "tab",
  "textbox",
  "treeitem",
]);

/** Roles that only group content; unnamed ones are flattened into their parent. */
const TRANSPARENT_ROLES = new Set(["none", "generic", "presentation", "LineBreak", "Section"]);
const SKIPPED_ROLES = new Set(["InlineTextBox"]);
const VALUE_ROLES = new Set(["textbox", "searchbox", "combobox", "spinbutton", "slider"]);

const BOOLEAN_STATES = [
  "disabled",
  "expanded",
  "selected",
  "required",
  "readonly",
  "focused",
  "modal",
] as const;

const BOOLEAN_STATE_BIT = new Map<string, number>(
  BOOLEAN_STATES.map((state, index) => [state, 1 << index]),
);

const MAX_NAME_CHARS = 200;

export interface AccessibilitySnapshotOptions {
  refs: ElementRefs;
  frameId: string;
  /** Only list controls, flat and in document order. */
  interactive?: boolean;
  /** Restrict the snapshot to the subtree of this DOM node. */
  rootBackendNodeId?: number;
  /** Child frame ids keyed by the backend node id of their iframe element. */
  childFrames?: ReadonlyMap<number, string>;
  maxChars: number;
}

export interface AccessibilitySnapshot {
  text: string;
  truncated: boolean;
  /** Whether `rootBackendNodeId` matched a node of the tree. */
  rootFound: boolean;
}

export interface AccessibilityFindOptions {
  refs: ElementRefs;
  frameId: string;
  text: string;
  interactive?: boolean;
  childFrames?: ReadonlyMap<number, string>;
  maxChars: number;
}

export interface AccessibilityFindResult {
  matches: string[];
  truncated: boolean;
}

interface ExtractedNodeProps {
  focusable: boolean;
  checked: unknown;
  pressed: unknown;
  level: number | undefined;
  stateMask: number;
}

const EMPTY_PROPS: ExtractedNodeProps = {
  focusable: false,
  checked: undefined,
  pressed: undefined,
  level: undefined,
  stateMask: 0,
};

function stringValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

function clip(text: string): string {
  // Once a normalized prefix overflows, its visible text and ellipsis are final.
  // Whitespace-heavy prefixes may still need the rest to decide either one.
  const end = MAX_NAME_CHARS * 2;
  let collapsed = text.slice(0, end).replace(/\s+/gu, " ").trim();
  if (text.length > end && collapsed.length <= MAX_NAME_CHARS) {
    collapsed = text.replace(/\s+/gu, " ").trim();
  }
  return collapsed.length > MAX_NAME_CHARS ? `${collapsed.slice(0, MAX_NAME_CHARS)}…` : collapsed;
}

/** Single-pass extraction of all AX properties needed for filtering and formatting. */
function extractNodeProperties(node: CdpAXNode): ExtractedNodeProps {
  const properties = node.properties;
  if (!properties || properties.length === 0) return EMPTY_PROPS;
  let focusable = false;
  let checked: unknown;
  let pressed: unknown;
  let level: number | undefined;
  let stateMask = 0;
  for (let i = 0; i < properties.length; i += 1) {
    const entry = properties[i]!;
    const val = entry.value.value;
    const stateBit = BOOLEAN_STATE_BIT.get(entry.name);
    if (stateBit !== undefined) {
      if (val === true) stateMask |= stateBit;
      continue;
    }
    switch (entry.name) {
      case "focusable":
        if (val === true) focusable = true;
        break;
      case "checked":
        if (checked === undefined) checked = val;
        break;
      case "pressed":
        if (pressed === undefined) pressed = val;
        break;
      case "level":
        if (level === undefined && typeof val === "number") level = val;
        break;
    }
  }
  return { focusable, checked, pressed, level, stateMask };
}

function formatNodeLine(
  node: CdpAXNode,
  role: string,
  name: string,
  props: ExtractedNodeProps,
  childFrame: string | undefined,
  ref: string | undefined,
): string {
  const parts = [role === "RootWebArea" ? "document" : role];
  if (name) parts.push(JSON.stringify(name));
  if (props.checked === "true" || props.checked === true) parts.push("[checked]");
  else if (props.checked === "mixed") parts.push("[checked=mixed]");
  if (props.pressed === "true" || props.pressed === true) parts.push("[pressed]");
  if (props.stateMask !== 0) {
    for (let i = 0; i < BOOLEAN_STATES.length; i += 1) {
      if ((props.stateMask & (1 << i)) !== 0) parts.push(`[${BOOLEAN_STATES[i]}]`);
    }
  }
  if (props.level !== undefined) parts.push(`[level=${props.level}]`);
  if (ref !== undefined) parts.push(`[ref=${ref}]`);
  if (childFrame) parts.push(`[frameId=${childFrame}]`);
  let line = parts.join(" ");
  if (VALUE_ROLES.has(role)) {
    const value = clip(stringValue(node.value?.value));
    if (value && value !== name) line += `: ${JSON.stringify(value)}`;
  }
  return line;
}

function buildNodeIndex(nodes: readonly CdpAXNode[]): {
  byId: Map<string, CdpAXNode>;
  roots: CdpAXNode[];
} {
  const byId = new Map<string, CdpAXNode>();
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i]!;
    byId.set(node.nodeId, node);
  }
  const roots: CdpAXNode[] = [];
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i]!;
    if (!node.parentId || !byId.has(node.parentId)) {
      roots.push(node);
    }
  }
  return { byId, roots };
}

export function renderAccessibilitySnapshot(
  nodes: readonly CdpAXNode[],
  options: AccessibilitySnapshotOptions,
): AccessibilitySnapshot {
  const { byId, roots: initialRoots } = buildNodeIndex(nodes);
  let roots = initialRoots;
  let rootFound = true;
  if (options.rootBackendNodeId !== undefined) {
    const scoped = nodes.find((node) => node.backendDOMNodeId === options.rootBackendNodeId);
    rootFound = scoped !== undefined;
    roots = scoped ? [scoped] : [];
  }

  const lines: string[] = [];
  let length = 0;
  let truncated = false;
  const push = (line: string): boolean => {
    if (length + line.length + 1 > options.maxChars) {
      truncated = true;
      return false;
    }
    lines.push(line);
    length += line.length + 1;
    return true;
  };

  const describe = (node: CdpAXNode, role: string, name: string, props: ExtractedNodeProps) => {
    const ref =
      node.backendDOMNodeId !== undefined && role !== "RootWebArea"
        ? options.refs.refFor({ backendNodeId: node.backendDOMNodeId, frameId: options.frameId })
        : undefined;
    const childFrame =
      node.backendDOMNodeId !== undefined
        ? options.childFrames?.get(node.backendDOMNodeId)
        : undefined;
    return formatNodeLine(node, role, name, props, childFrame, ref);
  };

  const walk = (node: CdpAXNode, depth: number, parentName: string): boolean => {
    const role = stringValue(node.role?.value);
    if (SKIPPED_ROLES.has(role)) return true;
    const childIds = node.childIds;
    const walkChildren = (childDepth: number, childParentName: string): boolean => {
      if (!childIds) return true;
      for (let i = 0; i < childIds.length; i += 1) {
        const child = byId.get(childIds[i]!);
        if (child && !walk(child, childDepth, childParentName)) return false;
      }
      return true;
    };

    if (options.interactive) {
      if (!node.ignored && role !== "RootWebArea" && node.backendDOMNodeId !== undefined) {
        const props = extractNodeProperties(node);
        if (INTERACTIVE_ROLES.has(role) || props.focusable) {
          const name = clip(stringValue(node.name?.value));
          if (!push(`- ${describe(node, role, name, props)}`)) return false;
        }
      }
      return walkChildren(0, "");
    }
    const name = clip(stringValue(node.name?.value));
    if (node.ignored || (TRANSPARENT_ROLES.has(role) && !name)) {
      return walkChildren(depth, parentName);
    }
    if (role === "StaticText") {
      if (!name || parentName.includes(name)) return true;
      return push(`${"  ".repeat(depth)}- text: ${JSON.stringify(name)}`);
    }
    const props = extractNodeProperties(node);
    if (!push(`${"  ".repeat(depth)}- ${describe(node, role, name, props)}`)) return false;
    return walkChildren(depth + 1, name);
  };

  for (let i = 0; i < roots.length; i += 1) {
    if (!walk(roots[i]!, 0, "")) break;
  }
  return { text: lines.join("\n"), truncated, rootFound };
}

/**
 * Filters the AX tree during traversal without formatting or registering refs for non-matching
 * nodes, stopping as soon as `maxChars` is reached.
 */
export function findInAccessibilitySnapshot(
  nodes: readonly CdpAXNode[],
  options: AccessibilityFindOptions,
): AccessibilityFindResult {
  const needle = options.text.toLowerCase();
  const needsFreshRefForMatch = needle.includes("ref=") || needle.includes("[ref");
  const { byId, roots } = buildNodeIndex(nodes);
  const matches: string[] = [];
  let length = 0;
  let truncated = false;

  const pushMatch = (trimmed: string): boolean => {
    if (length + trimmed.length > options.maxChars) {
      truncated = true;
      return false;
    }
    matches.push(trimmed);
    length += trimmed.length + 1;
    return true;
  };

  const matchAndPush = (
    node: CdpAXNode,
    role: string,
    name: string,
    props: ExtractedNodeProps,
  ): boolean => {
    const canHaveRef = node.backendDOMNodeId !== undefined && role !== "RootWebArea";
    const target = canHaveRef
      ? { backendNodeId: node.backendDOMNodeId!, frameId: options.frameId }
      : undefined;
    const childFrame =
      node.backendDOMNodeId !== undefined
        ? options.childFrames?.get(node.backendDOMNodeId)
        : undefined;
    if (needsFreshRefForMatch) {
      const ref = target ? options.refs.refFor(target) : undefined;
      const line = `- ${formatNodeLine(node, role, name, props, childFrame, ref)}`;
      if (!line.toLowerCase().includes(needle)) return true;
      return pushMatch(line);
    }
    // Check with any already-assigned ref without allocating; for unassigned ref-capable nodes,
    // use a NUL placeholder in the `[ref=...]` slot so adjacent text cannot false-match across it.
    const existingRef = target ? options.refs.peek(target) : undefined;
    const previewRef = existingRef ?? (target ? "\u0000" : undefined);
    const previewLine = `- ${formatNodeLine(node, role, name, props, childFrame, previewRef)}`;
    if (!previewLine.toLowerCase().includes(needle)) return true;
    const ref = existingRef ?? (target ? options.refs.refFor(target) : undefined);
    const line =
      ref === previewRef
        ? previewLine
        : `- ${formatNodeLine(node, role, name, props, childFrame, ref)}`;
    if (!line.toLowerCase().includes(needle)) return true;
    return pushMatch(line);
  };

  const walk = (node: CdpAXNode, parentName: string): boolean => {
    const role = stringValue(node.role?.value);
    if (SKIPPED_ROLES.has(role)) return true;
    const childIds = node.childIds;
    const walkChildren = (childParentName: string): boolean => {
      if (!childIds) return true;
      for (let i = 0; i < childIds.length; i += 1) {
        const child = byId.get(childIds[i]!);
        if (child && !walk(child, childParentName)) return false;
      }
      return true;
    };

    if (options.interactive) {
      if (!node.ignored && role !== "RootWebArea" && node.backendDOMNodeId !== undefined) {
        const props = extractNodeProperties(node);
        if (INTERACTIVE_ROLES.has(role) || props.focusable) {
          const name = clip(stringValue(node.name?.value));
          if (!matchAndPush(node, role, name, props)) return false;
        }
      }
      return walkChildren("");
    }
    const name = clip(stringValue(node.name?.value));
    if (node.ignored || (TRANSPARENT_ROLES.has(role) && !name)) {
      return walkChildren(parentName);
    }
    if (role === "StaticText") {
      if (!name || parentName.includes(name)) return true;
      const line = `- text: ${JSON.stringify(name)}`;
      if (!line.toLowerCase().includes(needle)) return true;
      return pushMatch(line);
    }
    const props = extractNodeProperties(node);
    if (!matchAndPush(node, role, name, props)) return false;
    return walkChildren(name);
  };

  for (let i = 0; i < roots.length; i += 1) {
    if (!walk(roots[i]!, "")) break;
  }
  return { matches, truncated };
}
