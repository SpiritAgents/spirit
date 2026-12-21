import { useEffect } from "react";
import {
  SpiritStreamdownMarkdown as SharedMarkdown,
  type SpiritStreamdownMarkdownProps as SharedProps,
} from "@spiritagent/ui/rendering/spirit-streamdown-markdown";
import { useAppearance } from "@/hooks/useAppearance";
import { containsPotentialMathSyntax, ensureKatexStylesLoaded } from "@/lib/lazy-katex-styles";

export type SpiritStreamdownMarkdownProps = Omit<SharedProps, "resolvedDark">;

export function SpiritStreamdownMarkdown(props: SpiritStreamdownMarkdownProps) {
  const { resolvedDark } = useAppearance();
  const shouldLoadKatexStyles =
    props.enableMath !== false && containsPotentialMathSyntax(props.content);

  useEffect(() => {
    if (!shouldLoadKatexStyles) {
      return;
    }
    void ensureKatexStylesLoaded().catch((error: unknown) => {
      console.error("[KaTeX] Failed to load stylesheet:", error);
    });
  }, [shouldLoadKatexStyles]);

  return <SharedMarkdown {...props} resolvedDark={resolvedDark} />;
}
