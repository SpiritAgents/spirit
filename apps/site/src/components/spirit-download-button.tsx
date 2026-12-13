import { useEffect, useState, type ComponentProps, type ReactNode } from "react";
import Link from "next/link";

import { Download } from "lucide-react";

import { Button } from "@spiritagent/ui/button";
import { useI18n } from "@/i18n/provider";
import { SPIRIT_LATEST_RELEASE_URL } from "@/lib/github-links";
import {
  resolveSpiritDownloadTarget,
  resolveSpiritDownloadUrlForTarget,
} from "@/lib/spirit-download-platform";
import { cn } from "@spiritagent/ui/cn";

const SPIRIT_DOWNLOAD_BUTTON_CLASSNAME =
  "h-9 cursor-pointer rounded-full bg-primary px-4 text-primary-foreground hover:bg-primary/90";

type SpiritDownloadButtonVariant = "page" | "platform";

type SpiritDownloadButtonProps = Omit<ComponentProps<typeof Button>, "asChild" | "children"> & {
  children?: ReactNode;
  iconClassName?: string;
  /** Nav uses `page` → /download; hero/footer CTAs use `platform` for CDN package URL. */
  downloadVariant?: SpiritDownloadButtonVariant;
};

function useSpiritPlatformDownloadState() {
  const { messages } = useI18n();
  const [label, setLabel] = useState(messages.common.download);
  const [href, setHref] = useState(SPIRIT_LATEST_RELEASE_URL);

  useEffect(() => {
    let cancelled = false;

    void (async () => {
      const target = await resolveSpiritDownloadTarget();

      if (cancelled) {
        return;
      }

      setHref(resolveSpiritDownloadUrlForTarget(target));
      setLabel(
        target ? messages.common.downloadForPlatform(target.platform) : messages.common.download,
      );
    })();

    return () => {
      cancelled = true;
    };
  }, [messages]);

  return { label, href };
}

function SpiritPlatformDownloadButton({
  children,
  className,
  iconClassName,
  ...props
}: Omit<SpiritDownloadButtonProps, "downloadVariant">) {
  const platformState = useSpiritPlatformDownloadState();

  return (
    <Button
      asChild
      size="sm"
      className={cn(SPIRIT_DOWNLOAD_BUTTON_CLASSNAME, className)}
      {...props}
    >
      <a href={platformState.href} rel="noopener noreferrer">
        <Download className={cn("size-3.5", iconClassName)} aria-hidden strokeWidth={1.75} />
        {children ?? platformState.label}
      </a>
    </Button>
  );
}

export function SpiritDownloadButton({
  children,
  className,
  iconClassName,
  downloadVariant = "page",
  ...props
}: SpiritDownloadButtonProps) {
  const { messages, localizedPath } = useI18n();

  if (downloadVariant === "page") {
    return (
      <Button
        asChild
        size="sm"
        className={cn(SPIRIT_DOWNLOAD_BUTTON_CLASSNAME, className)}
        {...props}
      >
        <Link href={localizedPath("/download")}>
          <Download className={cn("size-3.5", iconClassName)} aria-hidden strokeWidth={1.75} />
          {children ?? messages.common.download}
        </Link>
      </Button>
    );
  }

  return (
    <SpiritPlatformDownloadButton className={className} iconClassName={iconClassName} {...props}>
      {children}
    </SpiritPlatformDownloadButton>
  );
}
