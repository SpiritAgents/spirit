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

export function isElementRef(value: string): boolean {
  return REF_PATTERN.test(value.trim());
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

function stringValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

function clip(text: string): string {
  const collapsed = text.replace(/\s+/gu, " ").trim();
  return collapsed.length > MAX_NAME_CHARS ? `${collapsed.slice(0, MAX_NAME_CHARS)}…` : collapsed;
}

function property(node: CdpAXNode, name: string): unknown {
  return node.properties?.find((entry) => entry.name === name)?.value.value;
}

function isInteractive(node: CdpAXNode, role: string): boolean {
  return INTERACTIVE_ROLES.has(role) || property(node, "focusable") === true;
}

export function renderAccessibilitySnapshot(
  nodes: readonly CdpAXNode[],
  options: AccessibilitySnapshotOptions,
): AccessibilitySnapshot {
  const byId = new Map(nodes.map((node) => [node.nodeId, node]));
  let roots = nodes.filter((node) => !node.parentId || !byId.has(node.parentId));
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

  const describe = (node: CdpAXNode, role: string, name: string): string => {
    const parts = [role === "RootWebArea" ? "document" : role];
    if (name) parts.push(JSON.stringify(name));
    const checked = property(node, "checked");
    if (checked === "true" || checked === true) parts.push("[checked]");
    else if (checked === "mixed") parts.push("[checked=mixed]");
    const pressed = property(node, "pressed");
    if (pressed === "true" || pressed === true) parts.push("[pressed]");
    for (const state of BOOLEAN_STATES) {
      if (property(node, state) === true) parts.push(`[${state}]`);
    }
    const level = property(node, "level");
    if (typeof level === "number") parts.push(`[level=${level}]`);
    if (node.backendDOMNodeId !== undefined && role !== "RootWebArea") {
      parts.push(
        `[ref=${options.refs.refFor({ backendNodeId: node.backendDOMNodeId, frameId: options.frameId })}]`,
      );
    }
    const childFrame =
      node.backendDOMNodeId !== undefined
        ? options.childFrames?.get(node.backendDOMNodeId)
        : undefined;
    if (childFrame) parts.push(`[frameId=${childFrame}]`);
    let line = parts.join(" ");
    const value = clip(stringValue(node.value?.value));
    if (value && VALUE_ROLES.has(role) && value !== name) line += `: ${JSON.stringify(value)}`;
    return line;
  };

  const walk = (node: CdpAXNode, depth: number, parentName: string): boolean => {
    const role = stringValue(node.role?.value);
    if (SKIPPED_ROLES.has(role)) return true;
    const name = clip(stringValue(node.name?.value));
    const children = (node.childIds ?? [])
      .map((id) => byId.get(id))
      .filter((child): child is CdpAXNode => child !== undefined);
    const walkChildren = (childDepth: number, childParentName: string): boolean => {
      for (const child of children) {
        if (!walk(child, childDepth, childParentName)) return false;
      }
      return true;
    };

    if (options.interactive) {
      if (
        !node.ignored &&
        role !== "RootWebArea" &&
        isInteractive(node, role) &&
        node.backendDOMNodeId !== undefined
      ) {
        if (!push(`- ${describe(node, role, name)}`)) return false;
      }
      return walkChildren(0, name);
    }
    if (node.ignored || (TRANSPARENT_ROLES.has(role) && !name)) {
      return walkChildren(depth, parentName);
    }
    if (role === "StaticText") {
      if (!name || parentName.includes(name)) return true;
      return push(`${"  ".repeat(depth)}- text: ${JSON.stringify(name)}`);
    }
    if (!push(`${"  ".repeat(depth)}- ${describe(node, role, name)}`)) return false;
    return walkChildren(depth + 1, name);
  };

  for (const root of roots) {
    if (!walk(root, 0, "")) break;
  }
  return { text: lines.join("\n"), truncated, rootFound };
}
