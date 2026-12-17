import Image from "next/image";

import { cn } from "@spiritagent/ui/cn";

type BlogCoverImageProps = {
  cover?: string;
  coverDark?: string;
  sizes?: string;
  className?: string;
};

const DEFAULT_SIZES = "(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 40vw";

function isSvgAsset(src: string): boolean {
  return src.toLowerCase().endsWith(".svg");
}

/**
 * Renders a blog post cover image with optional light/dark dual-asset switching.
 * Falls back cleanly to the muted surface token when no cover path is set.
 */
export function BlogCoverImage({
  cover,
  coverDark,
  sizes = DEFAULT_SIZES,
  className,
}: BlogCoverImageProps) {
  return (
    <div
      aria-hidden
      className={cn("relative overflow-hidden bg-muted dark:bg-[#111111]", className)}
    >
      {cover && coverDark ? (
        <>
          <Image
            src={cover}
            alt=""
            fill
            sizes={sizes}
            unoptimized={isSvgAsset(cover)}
            className="object-cover dark:hidden"
          />
          <Image
            src={coverDark}
            alt=""
            fill
            sizes={sizes}
            unoptimized={isSvgAsset(coverDark)}
            className="hidden object-cover dark:block"
          />
        </>
      ) : cover || coverDark ? (
        <Image
          src={(cover ?? coverDark)!}
          alt=""
          fill
          sizes={sizes}
          unoptimized={isSvgAsset((cover ?? coverDark)!)}
          className="object-cover"
        />
      ) : null}
    </div>
  );
}
