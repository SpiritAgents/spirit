import { createMarkdownRenderer, type MarkdownProps } from "fumadocs-core/content/md";

const { Markdown } = createMarkdownRenderer({
  remarkRehypeOptions: {
    handlers: {
      text(_state, node, parent) {
        // Fumadocs wraps plain-text matches in <mark>. Leave raw HTML disabled.
        const before = parent?.children[parent.children.indexOf(node) - 1];
        const text = { type: "text", value: node.value } as const;
        return before?.type === "html" && before.value === "<mark>"
          ? { type: "element", tagName: "mark", properties: {}, children: [text] }
          : text;
      },
    },
  },
});

const components: MarkdownProps["components"] = {
  a: ({ children }) => <span>{children}</span>,
  img: ({ alt }) => <span>{alt}</span>,
  strong: ({ children }) => (
    <strong className="font-medium text-popover-foreground">{children}</strong>
  ),
  code: ({ children }) => (
    <code dir="ltr" className="rounded-md border bg-secondary px-px text-secondary-foreground">
      {children}
    </code>
  ),
  pre: ({ children }) => (
    <pre dir="ltr" className="my-0.5 max-h-20 overflow-hidden rounded-md border bg-secondary p-2">
      {children}
    </pre>
  ),
  mark: ({ children }) => <mark className="bg-transparent text-primary underline">{children}</mark>,
};

export default function SearchExcerpt({ content }: { content: string }) {
  return <Markdown components={components}>{content}</Markdown>;
}
