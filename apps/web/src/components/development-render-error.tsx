import { SpiritGlassLogo } from "@spiritagent/brand";
import { Check } from "@spiritagent/icons/check";
import { ChevronRight } from "@spiritagent/icons/chevron-right";
import { Copy } from "@spiritagent/icons/copy";
import {
  AnimatedCollapse,
  AnimatedCollapseContent,
  AnimatedCollapseTrigger,
} from "@spiritagent/ui/animated-collapse";
import { Button, buttonVariants } from "@spiritagent/ui/button";
import { cn } from "@spiritagent/ui/cn";
import { CircleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

// Vite adds cache keys before the line and column. Keep the original stack for copying.
function firstSourceLocation(stack: string) {
  for (const frame of stack.split("\n").slice(1)) {
    if (frame.includes("/node_modules/")) continue;
    const match = frame.match(/\/(src\/[^?\s)]+)(?:\?[^\s)]*)?(:\d+:\d+)\)?$/);
    if (match) return match[1] + match[2];
  }
}

export function DevelopmentRenderError({ error }: { error: Error }) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "failed">("idle");
  const summary = String(error);
  const stack = error.stack || summary;
  const source = firstSourceLocation(stack);

  useEffect(() => {
    if (copyStatus === "idle") return;
    const timer = window.setTimeout(() => setCopyStatus("idle"), 2000);
    return () => window.clearTimeout(timer);
  }, [copyStatus]);

  async function copyStack() {
    try {
      await navigator.clipboard.writeText(stack);
      setCopyStatus("copied");
    } catch {
      setCopyStatus("failed");
      setExpanded(true);
    }
  }

  return (
    <main className="flex min-h-0 flex-1 flex-col bg-background text-foreground [html.spirit-desktop-translucency_&]:bg-background/70">
      <div aria-hidden className="electron-drag h-12 shrink-0" />
      <div className="flex flex-1 flex-col overflow-auto px-5 pb-12">
        <div className="mx-auto my-auto w-full max-w-xl shrink-0">
          <SpiritGlassLogo width={48} className="mx-auto mb-5" />
          <h1 className="text-center text-3xl font-medium tracking-tight">
            {t("developmentRenderError.title")}
          </h1>
          <p className="mt-2 text-center text-sm text-pretty text-foreground/65">
            {t("developmentRenderError.description")}
          </p>
          <AnimatedCollapse
            open={expanded}
            onOpenChange={setExpanded}
            className="my-6 overflow-hidden rounded-xl border bg-card/80"
          >
            <div role="alert" className="flex items-start gap-3 p-4">
              <CircleAlert
                aria-hidden
                strokeWidth={1.75}
                className="mt-0.5 size-4 shrink-0 text-destructive"
              />
              <div data-spirit-selectable="text" className="min-w-0 wrap-anywhere">
                <p className="line-clamp-3 text-sm font-medium">{summary}</p>
                {source && (
                  <p dir="ltr" className="mt-1.5 font-mono text-xs text-foreground/65">
                    {source}
                  </p>
                )}
              </div>
            </div>
            <div className="relative isolate flex flex-wrap items-center justify-between gap-1 border-t bg-muted/40 px-2 py-1.5">
              {/* Extend the toggle behind the whole footer, leaving Copy as an independent button. */}
              <AnimatedCollapseTrigger
                className={cn(
                  buttonVariants({ variant: "ghost", size: "sm" }),
                  "before:absolute before:inset-0 before:-z-10 hover:bg-transparent hover:before:bg-canvas-hover",
                  "focus-visible:ring-0 focus-visible:before:inset-ring-2 focus-visible:before:inset-ring-ring/50",
                  "aria-expanded:bg-transparent aria-[expanded=false]:before:rounded-b-xl",
                )}
              >
                <ChevronRight
                  aria-hidden
                  strokeWidth={1.75}
                  className={cn(
                    "transition-transform duration-150 motion-reduce:transition-none",
                    expanded ? "rotate-90" : "rtl:rotate-180",
                  )}
                />
                {t("developmentRenderError.stackTrace")}
              </AnimatedCollapseTrigger>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={copyStack}
                aria-live="polite"
              >
                {copyStatus === "copied" ? (
                  <Check aria-hidden strokeWidth={1.75} />
                ) : (
                  <Copy aria-hidden strokeWidth={1.75} />
                )}
                {copyStatus === "failed"
                  ? t("developmentRenderError.copyFailed")
                  : copyStatus === "copied"
                    ? t("common.copied")
                    : t("common.copy")}
              </Button>
            </div>
            <AnimatedCollapseContent>
              <pre
                dir="ltr"
                tabIndex={0}
                data-spirit-selectable="text"
                className="max-h-[32dvh] overflow-auto border-t p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere"
              >
                {stack.split(/(\(https?:\/\/[^\n]+\)$)/m).map((part, index) =>
                  index % 2 === 0 ? (
                    part
                  ) : (
                    <span
                      key={index}
                      className="inline-block w-full pl-7 text-[11px] text-foreground/65"
                    >
                      {part}
                    </span>
                  ),
                )}
              </pre>
            </AnimatedCollapseContent>
          </AnimatedCollapse>
          <Button
            type="button"
            className="mx-auto flex px-4"
            onClick={() => window.location.reload()}
          >
            {t("titleBar.reload")}
          </Button>
        </div>
      </div>
    </main>
  );
}
