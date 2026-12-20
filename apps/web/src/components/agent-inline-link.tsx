import type { MarkdownLinkComponentProps } from "@spiritagent/ui/rendering/markdown-message-components";
import { AgentLinkFavicon } from "@/components/agent-link-favicon";
import { AgentLinkPreviewCard } from "@/components/agent-link-preview-card";
import { useAgentLinkPreview } from "@/components/agent-link-preview-context";
import { Tooltip, TooltipContent, TooltipTrigger } from "@spiritagent/ui/tooltip";
import { useAppearance } from "@/hooks/useAppearance";
import { cn } from "@spiritagent/ui/cn";

export function AgentInlineLink({
  muted: _muted,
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

  const link = (
    <a
      href={href}
      className={cn(
        "inline rounded-sm text-spirit-blue no-underline underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
        className,
      )}
      {...props}
    >
      {isHttp ? (
        <AgentLinkFavicon
          preview={preview}
          resolvedDark={resolvedDark}
          className="me-1 inline-block size-3.5 align-[-0.125em]"
        />
      ) : null}
      {children}
    </a>
  );

  if (!isHttp) return link;

  return (
    <Tooltip delayDuration={300}>
      <Tooltip.Zone asChild>
        <TooltipTrigger asChild>{link}</TooltipTrigger>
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
