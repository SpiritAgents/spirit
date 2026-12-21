import {
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
  type AnchorHTMLAttributes,
  type FocusEvent,
  type PointerEvent,
} from "react";

import { Globe } from "@spiritagent/icons/globe";
import type { MarkdownLinkComponentProps } from "@spiritagent/ui/rendering/markdown-message-components";
import { AgentLinkFavicon } from "@/components/agent-link-favicon";
import { AgentLinkPreviewCard } from "@/components/agent-link-preview-card";
import { useAgentLinkPreview } from "@/components/agent-link-preview-context";
import type { AgentLinkPreview } from "@/lib/agent-link-preview";
import { Tooltip, TooltipContent, TooltipTrigger } from "@spiritagent/ui/tooltip";
import { useAppearance } from "@/hooks/useAppearance";
import { cn } from "@spiritagent/ui/cn";

/** Short hover-intent delay so rapid pointer sweeps across link-heavy replies do not fan out fetches. */
const HOVER_INTENT_DELAY_MS = 75;

const ThemedAgentLinkFavicon = memo(function ThemedAgentLinkFavicon({
  preview,
  className,
}: {
  preview: AgentLinkPreview;
  className?: string;
}) {
  const { resolvedDark } = useAppearance();
  return <AgentLinkFavicon preview={preview} resolvedDark={resolvedDark} className={className} />;
});

const ThemedAgentLinkPreviewCard = memo(function ThemedAgentLinkPreviewCard({
  href,
  preview,
  target,
  rel,
  onClick,
}: {
  href: string;
  preview: AgentLinkPreview | null | undefined;
} & Pick<AnchorHTMLAttributes<HTMLAnchorElement>, "target" | "rel" | "onClick">) {
  const { resolvedDark } = useAppearance();
  return (
    <AgentLinkPreviewCard
      href={href}
      preview={preview}
      resolvedDark={resolvedDark}
      target={target}
      rel={rel}
      onClick={onClick}
    />
  );
});

export const AgentInlineLink = memo(function AgentInlineLink({
  muted: _muted,
  streaming = false,
  className,
  href,
  children,
  onPointerEnter,
  onPointerLeave,
  onFocus,
  ...props
}: MarkdownLinkComponentProps) {
  const hrefValue = href?.trim() ?? "";
  const isHttp = /^https?:\/\//i.test(hrefValue);
  const canFetch = isHttp && !streaming;
  const [requestState, setRequestState] = useState<{ href: string; key: number } | null>(null);
  const hoverTimerRef = useRef<number | null>(null);
  const pointerInsideRef = useRef(false);

  const preview = useAgentLinkPreview(canFetch ? hrefValue : undefined, {
    enabled: canFetch && requestState?.href === hrefValue,
    requestKey: requestState?.href === hrefValue ? requestState.key : 0,
  });

  const clearHoverTimer = useCallback(() => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
  }, []);

  const triggerPreviewFetch = useCallback(() => {
    setRequestState((prev) => ({
      href: hrefValue,
      key: prev?.href === hrefValue ? prev.key + 1 : 1,
    }));
  }, [hrefValue]);

  useEffect(() => {
    clearHoverTimer();
    if (canFetch && pointerInsideRef.current) {
      hoverTimerRef.current = window.setTimeout(() => {
        hoverTimerRef.current = null;
        triggerPreviewFetch();
      }, HOVER_INTENT_DELAY_MS);
    }
    return clearHoverTimer;
  }, [canFetch, clearHoverTimer, hrefValue, triggerPreviewFetch]);

  const handlePointerEnter = useCallback(
    (event: PointerEvent<HTMLAnchorElement>) => {
      onPointerEnter?.(event);
      pointerInsideRef.current = true;
      if (!canFetch || (requestState?.href === hrefValue && preview != null)) {
        return;
      }
      clearHoverTimer();
      hoverTimerRef.current = window.setTimeout(() => {
        hoverTimerRef.current = null;
        triggerPreviewFetch();
      }, HOVER_INTENT_DELAY_MS);
    },
    [
      canFetch,
      clearHoverTimer,
      hrefValue,
      onPointerEnter,
      preview,
      requestState,
      triggerPreviewFetch,
    ],
  );

  const handlePointerLeave = useCallback(
    (event: PointerEvent<HTMLAnchorElement>) => {
      onPointerLeave?.(event);
      pointerInsideRef.current = false;
      clearHoverTimer();
    },
    [clearHoverTimer, onPointerLeave],
  );

  const handleFocus = useCallback(
    (event: FocusEvent<HTMLAnchorElement>) => {
      onFocus?.(event);
      if (!canFetch || (requestState?.href === hrefValue && preview != null)) {
        return;
      }
      clearHoverTimer();
      triggerPreviewFetch();
    },
    [canFetch, clearHoverTimer, hrefValue, onFocus, preview, requestState, triggerPreviewFetch],
  );

  const handleTooltipOpenChange = useCallback(
    (open: boolean) => {
      if (open && canFetch && !(requestState?.href === hrefValue && preview != null)) {
        clearHoverTimer();
        triggerPreviewFetch();
      }
    },
    [canFetch, clearHoverTimer, hrefValue, preview, requestState, triggerPreviewFetch],
  );

  const link = (
    <a
      href={href}
      className={cn(
        "inline rounded-sm text-spirit-blue no-underline underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
        className,
      )}
      onPointerEnter={isHttp ? handlePointerEnter : onPointerEnter}
      onPointerLeave={isHttp ? handlePointerLeave : onPointerLeave}
      onFocus={isHttp ? handleFocus : onFocus}
      {...props}
    >
      {isHttp ? (
        preview ? (
          <ThemedAgentLinkFavicon
            preview={preview}
            className="me-1 inline-block size-3.5 align-[-0.125em]"
          />
        ) : (
          <Globe
            aria-hidden
            data-agent-link-favicon="fallback"
            className="me-1 inline-block size-3.5 shrink-0 align-[-0.125em]"
            strokeWidth={1.75}
          />
        )
      ) : null}
      {children}
    </a>
  );

  if (!isHttp) return link;

  return (
    <Tooltip delayDuration={300} onOpenChange={handleTooltipOpenChange}>
      <Tooltip.Zone asChild>
        <TooltipTrigger asChild>{link}</TooltipTrigger>
      </Tooltip.Zone>
      <TooltipContent
        appearance="detail"
        sideOffset={8}
        collisionPadding={8}
        className="w-80 overflow-hidden p-0"
      >
        <ThemedAgentLinkPreviewCard
          href={hrefValue}
          preview={preview}
          target={props.target}
          rel={props.rel}
          onClick={props.onClick}
        />
      </TooltipContent>
    </Tooltip>
  );
});
