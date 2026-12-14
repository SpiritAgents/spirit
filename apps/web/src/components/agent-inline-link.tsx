import type { MarkdownLinkComponentProps } from "@spiritagent/ui/rendering/markdown-message-components";
import { AgentLinkFavicon } from "@/components/agent-link-favicon";
import { AgentLinkPreviewCard } from "@/components/agent-link-preview-card";
import { useAgentLinkPreview } from "@/components/agent-link-preview-context";
import { TextLink } from "@spiritagent/ui/link";
import { Tooltip, TooltipContent, TooltipTrigger } from "@spiritagent/ui/tooltip";
import { useAppearance } from "@/hooks/useAppearance";
import { cn } from "@spiritagent/ui/cn";

export function AgentInlineLink({
  muted = false,
  streaming = false,
  className,
  href,
  children,
  ...props
}: MarkdownLinkComponentProps) {
  const { resolvedDark } = useAppearance();
  const hrefValue = href?.trim() ?? "";
  const isHttp = /^https?:\/\//i.test(hrefValue);
  const preview = useAgentLinkPreview(isHttp && !streaming ? hrefValue : undefined);

  if (!isHttp) {
    return (
      <TextLink muted={muted} className={className} href={href} {...props}>
        {children}
      </TextLink>
    );
  }

  return (
    <Tooltip delayDuration={300}>
      <Tooltip.Zone asChild>
        <TooltipTrigger asChild>
          <a
            href={href}
            className={cn(
              "group inline rounded-sm no-underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
              muted
                ? "text-muted-foreground hover:text-chrome-emphasis/80"
                : "text-foreground hover:text-chrome-emphasis/80",
              className,
            )}
            {...props}
          >
            <AgentLinkFavicon
              preview={preview}
              resolvedDark={resolvedDark}
              className="me-1 inline-block size-3.5 align-[-0.125em]"
            />
            <span className="underline underline-offset-2">{children}</span>
          </a>
        </TooltipTrigger>
      </Tooltip.Zone>
      <TooltipContent
        appearance="detail"
        sideOffset={8}
        collisionPadding={8}
        className="w-80 overflow-hidden p-0"
      >
        <AgentLinkPreviewCard
          href={hrefValue}
          preview={preview}
          resolvedDark={resolvedDark}
          target={props.target}
          rel={props.rel}
          onClick={props.onClick}
        />
      </TooltipContent>
    </Tooltip>
  );
}
