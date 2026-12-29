export function MarkdownMediaPlaceholder({
  alt,
  text,
  loading = false,
}: {
  alt?: string;
  text: string;
  loading?: boolean;
}) {
  const description = alt?.trim();
  const label = description ? `${description} — ${text}` : text;
  return (
    <span
      role={loading ? "status" : "img"}
      aria-label={loading ? undefined : label}
      className="my-3 flex min-h-28 w-full flex-col items-center justify-center gap-1 rounded-md border border-dashed border-border/50 bg-muted/20 px-3 text-center text-xs text-muted-foreground"
    >
      {loading ? <span className="sr-only">{label}</span> : null}
      <span aria-hidden>{text}</span>
      {!loading && description ? (
        <span aria-hidden className="max-w-full truncate text-foreground-subtle">
          {description}
        </span>
      ) : null}
    </span>
  );
}
