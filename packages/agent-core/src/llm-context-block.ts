export const LLM_CONTEXT_TAGS = {
  rules: "rules",
  skills_catalog: "skills_catalog",
  mcp_catalog: "mcp_catalog",
  attribution: "attribution",
  extensions: "extensions",
  dreams: "dreams",
  basic_info: "basic_info",
  compact_context: "compact_context",
  compact_progress: "compact_progress",
  dream_collector: "dream_collector",
  nested_agents: "nested_agents",
} as const;

export function llmContextOpenTag(tag: string): string {
  return `<${tag}>`;
}

export function llmContextCloseTag(tag: string): string {
  return `</${tag}>`;
}

export function wrapLlmContextBlock(tag: string, body: string): string {
  return `${llmContextOpenTag(tag)}\n${body.trimEnd()}\n${llmContextCloseTag(tag)}`;
}

export function unwrapLlmContextBlock(tag: string, text: string): string | undefined {
  const open = llmContextOpenTag(tag);
  const close = llmContextCloseTag(tag);
  const start = text.indexOf(open);
  if (start < 0) {
    return undefined;
  }

  const bodyStart = start + open.length;
  const afterOpen = text[bodyStart] === "\n" ? bodyStart + 1 : bodyStart;
  const end = text.lastIndexOf(close);
  if (end < afterOpen) {
    return undefined;
  }

  const raw = text.slice(afterOpen, end);
  return raw.endsWith("\n") ? raw.slice(0, -1) : raw;
}

export function includesLlmContextBlock(content: string, tag: string): boolean {
  return content.includes(llmContextOpenTag(tag));
}

export function findEarliestContextBlockIndex(content: string, tags: readonly string[]): number {
  const indices = tags
    .map((tag) => content.indexOf(llmContextOpenTag(tag)))
    .filter((index) => index >= 0);
  if (indices.length === 0) {
    return -1;
  }
  return Math.min(...indices);
}

export function wrapCompactContextBlock(context: string): string {
  return wrapLlmContextBlock(LLM_CONTEXT_TAGS.compact_context, context);
}

export function unwrapCompactContextBlock(text: string): string | undefined {
  return unwrapLlmContextBlock(LLM_CONTEXT_TAGS.compact_context, text);
}

export function isCompactContextBlock(text: string): boolean {
  const tag = LLM_CONTEXT_TAGS.compact_context;
  return text.startsWith(llmContextOpenTag(tag)) && text.endsWith(llmContextCloseTag(tag));
}

export const COMPACT_PROGRESS_TEXT = wrapLlmContextBlock(
  LLM_CONTEXT_TAGS.compact_progress,
  "compacting history",
);
